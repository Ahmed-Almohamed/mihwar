const now = () => Math.floor(Date.now()/1000);
const modelPattern = /^[a-z0-9_.]+$/;
const inventoryModels = ['product.product','stock.warehouse'];
const isConfigured = env => !!env.ODOO_URL && !!env.ODOO_API_KEY && Number(env.ODOO_COMPANY_ID) > 0;
const query = (db, sql, ...args) => db.prepare(sql).bind(...args);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
const errorCode = error => /^(odoo_[a-z0-9_]+)$/.test(error.message) ? error.message : 'odoo_connection_failed';

async function call(env, model, method, parameters) {
  if (!isConfigured(env)) throw Error('odoo_not_configured');
  const target = new URL(env.ODOO_URL);
  if (target.protocol !== 'https:' || target.username || target.password || !modelPattern.test(model)) throw Error('odoo_invalid_configuration');
  const headers = { Authorization: `Bearer ${env.ODOO_API_KEY}`, 'Content-Type': 'application/json' };
  if (env.ODOO_DATABASE) headers['X-Odoo-Database'] = env.ODOO_DATABASE;
  const response = await fetch(`${target.origin}/json/2/${model}/${method}`, {
    method: 'POST', headers, body: JSON.stringify({
      ...parameters, context: { allowed_company_ids: [Number(env.ODOO_COMPANY_ID)], lang: 'en_US' }
    }), redirect: 'error', signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw Error(`odoo_http_${response.status}`);
  return response.json();
}

async function* readPages(env, model, domain, fields) {
  if (!inventoryModels.includes(model)) throw Error('odoo_invalid_configuration');
  let last = 0;
  for (;;) {
    const rows = await call(env, model, 'search_read', { domain: [...domain,['id','>',last]], fields, limit: 100, order: 'id asc' });
    if (!Array.isArray(rows) || rows.some(row => !Number.isSafeInteger(row.id) || row.id <= last)) throw Error('odoo_invalid_response');
    if (!rows.length) return;
    yield rows;
    if (rows.length < 100) return;
    last = rows.at(-1).id;
  }
}

export async function syncCatalog(env) {
  const db = env.DB;
  let products = 0;
  let warehouses = 0;
  let unmapped = 0;
  try {
    const company = Number(env.ODOO_COMPANY_ID);
    for await (const rows of readPages(env, 'product.product', [['default_code','!=',false],['active','in',[true,false]],['company_id','in',[false,company]]], ['id','default_code','display_name','active'])) {
      const statements = rows.filter(row => typeof row.default_code === 'string' && row.default_code.trim()).map(row => query(db,
        `INSERT INTO products(id,sku,name,active) SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM product_overrides WHERE id=? OR original_sku=?) AND NOT EXISTS (SELECT 1 FROM products WHERE id>50000000 AND sku=?)
         ON CONFLICT(id) DO UPDATE SET sku=excluded.sku,name=excluded.name,active=excluded.active`,
        row.id,row.default_code,row.display_name,row.active ? 1 : 0,row.id,row.default_code,row.default_code));
      if (statements.length) await db.batch(statements);
      products += statements.length;
    }
    const branchMap = JSON.parse(env.ODOO_WAREHOUSE_BRANCHES || '{}');
    for await (const rows of readPages(env, 'stock.warehouse', [['company_id','=',company]], ['id','name','lot_stock_id'])) {
      for (const row of rows) {
        const location = row.lot_stock_id?.[0];
        if (!location) continue;
        const mapping = await query(db, 'SELECT id,kind FROM warehouses WHERE odoo_id=?', location).first();
        if (mapping) {
          if (mapping.kind === 'odoo') await query(db, 'UPDATE warehouses SET name=? WHERE id=?',row.name,mapping.id).run();
          warehouses++;
          continue;
        }
        const branch = branchMap[row.id];
        if (!['sa','sy','iq'].includes(branch)) { unmapped++; continue; }
        await query(db, "INSERT INTO warehouses(id,name,branch,kind,odoo_id) VALUES(?,?,?,'odoo',?) ON CONFLICT(odoo_id) DO NOTHING",
          `odoo-${location}`,row.name,branch,location).run();
        warehouses++;
      }
    }
    return { products, warehouses, unmapped };
  } catch (error) {
    throw Object.assign(Error(error.message.includes('products.sku') ? 'odoo_duplicate_sku' : errorCode(error)), { status: 502 });
  }
}

const fields = ['id','x_name','x_kind','x_reference','x_source','x_actor','x_action','x_changed_at','x_deleted','x_company_id/.id','x_payload','x_details'];

async function send(env, row) {
  if ((row.source && !row.source_odoo) || (row.destination && !row.destination_odoo)) throw Error('odoo_location_unmapped');
  let remoteProduct = row.product;
  if (row.product > 50000000) {
    const matches = await call(env,'product.product','search_read',{domain:[['default_code','=',row.sku],['company_id','in',[false,Number(env.ODOO_COMPANY_ID)]]],fields:['id'],limit:2});
    if (matches.length !== 1) throw Error('odoo_product_unmapped');
    remoteProduct = matches[0].id;
  }
  const details = JSON.parse(row.details);
  const payload = {
    event_id: row.id, reference: row.reference, reverses: row.original, movement: row.kind,
    branch: row.branch, store: row.store, store_name: row.store_name,
    product_id: remoteProduct, sku: row.sku, quantity: row.quantity,
    source: row.source ? { id: row.source, name: row.source_name, odoo_location_id: row.source_odoo } : null,
    destination: row.destination ? { id: row.destination, name: row.destination_name, odoo_location_id: row.destination_odoo } : null,
    salla_order: details.order || details.originalDetails?.order || null,
    technician: row.technician_name, technician_id: row.technician,
    actor: row.actor_name, created_at_utc: row.created_at, currency: row.currency,
    details
  };
  const data = [[`x_mihwar_sync.event_${row.id.replaceAll('-','')}`,
    `${row.sku} · ${row.reference}`, row.kind, row.reference, 'مِحور', row.actor_name,
    row.kind === 'reversal' ? 'reversal' : 'insert',row.created_at, 'False',String(env.ODOO_COMPANY_ID),
    JSON.stringify(payload),`<div dir="rtl"><p>${escape(row.kind)} · ${escape(row.sku)} × ${row.quantity}</p><p>${escape(row.source_name)} → ${escape(row.destination_name)}</p></div>`]];
  const result = await call(env, env.ODOO_EVENT_MODEL || 'x_madar_event', 'load', { fields, data });
  if (result?.ids?.length !== 1 || result.messages?.some(message => message.type === 'error')) throw Error('odoo_import_rejected');
}

export async function drainOdoo(env) {
  if (!isConfigured(env)) return { configured: false };
  const db = env.DB;
  const token = crypto.randomUUID();
  const lock = await query(db, 'UPDATE integration_lock SET token=?,expires=? WHERE id=1 AND expires<=? RETURNING id',
    token,now()+150,now()).first();
  if (!lock) return { running: true };
  let sent = 0;
  try {
    const rows = (await query(db, `SELECT q.seq,q.attempts,q.retry_at,m.*,p.sku,s.name store_name,u.name technician_name,
      src.odoo_id source_odoo,dst.odoo_id destination_odoo,src.name source_name,dst.name destination_name
      FROM outbox q JOIN movements m ON m.id=q.event JOIN products p ON p.id=m.product
      LEFT JOIN stores s ON s.id=m.store LEFT JOIN users u ON u.id=m.technician
      LEFT JOIN warehouses src ON src.id=m.source LEFT JOIN warehouses dst ON dst.id=m.destination
      WHERE q.sent_at IS NULL ORDER BY q.seq LIMIT 3`).all()).results;
    for (const row of rows) {
      if (row.retry_at > now()) break;
      try {
        await send(env,row);
        await query(db, 'UPDATE outbox SET sent_at=CURRENT_TIMESTAMP,error=NULL WHERE seq=?',row.seq).run();
        sent++;
      } catch (error) {
        const code = errorCode(error);
        await query(db, 'UPDATE outbox SET attempts=attempts+1,error=?,retry_at=? WHERE seq=?',
          code,now()+Math.min(900,30*2**Math.min(row.attempts,5)),row.seq).run();
        return { sent, error: code };
      }
    }
    return { sent };
  } finally {
    await query(db, 'UPDATE integration_lock SET token=NULL,expires=0 WHERE id=1 AND token=?',token).run();
  }
}

export async function integrationStatus(env) {
  const db = env.DB;
  const counts = await query(db, 'SELECT COUNT(*) total,COUNT(sent_at) sent,COUNT(*)-COUNT(sent_at) pending,MAX(sent_at) last_sent FROM outbox').first();
  const errors = (await query(db, `SELECT q.event,q.attempts,q.error,q.retry_at,m.reference,m.kind
    FROM outbox q JOIN movements m ON m.id=q.event WHERE q.error IS NOT NULL ORDER BY q.seq LIMIT 100`).all()).results;
  return { configured: isConfigured(env), ...counts, errors };
}
