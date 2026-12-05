import { syncCatalog, drainOdoo, integrationStatus } from './odoo.js';

const encoder = new TextEncoder();
const ttl = 12 * 60 * 60;
const roles = ['admin', 'warehouse', 'technician', 'maintenance'];
const now = () => Math.floor(Date.now() / 1000);
const id = () => crypto.randomUUID();
const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
const digest = async text => hex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
const query = (db, sql, ...args) => db.prepare(sql).bind(...args);
const one = (db, sql, ...args) => query(db, sql, ...args).first();
const all = async (db, sql, ...args) => (await query(db, sql, ...args).all()).results;
const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

function fail(code, status = 400) {
  throw Object.assign(new Error(code), { status });
}

function allow(user, ...allowed) {
  if (!allowed.includes(user.role)) fail('forbidden', 403);
}

function within(user, branch) {
  if (user.role !== 'admin' && user.branch !== branch) fail('forbidden', 403);
}

function found(value) {
  if (!value) fail('not_found', 404);
  return value;
}

function field(value, max = 160, required = true) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (clean.length > max || (required && !clean)) fail('invalid_input');
  return clean;
}

function number(value, min = 1, max = 1e8) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') fail('invalid_input');
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < min || result > max) fail('invalid_input');
  return result;
}

function date(value) {
  const result = field(value, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result)) fail('invalid_date');
  const parsed = new Date(result);
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== result) fail('invalid_date');
  return result;
}

function phone(value) {
  const normalized = field(value, 35, false).replace(/[\s()+-]/g, '')
    .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 1632))
    .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 1776));
  if (normalized && !/^\d{7,16}$/.test(normalized)) fail('invalid_phone');
  return normalized;
}

function loginName(value) {
  const login = field(value, 64).toLowerCase();
  if (!/^[a-z0-9][a-z0-9._@+-]{2,63}$/.test(login)) fail('invalid_login');
  return login;
}

async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode(salt), iterations: 100000 }, key, 256));
}

function same(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return difference === 0;
}

function cookie(request, token, maxAge) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `mihwar=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

async function userFor(request, db) {
  const token = /(?:^|;\s*)mihwar=([\da-f]{64})(?:;|$)/.exec(request.headers.get('Cookie') || '')?.[1];
  if (!token) fail('unauthorized', 401);
  const hash = await digest(token);
  const user = await one(db, `SELECT u.id,u.name,u.login,u.role,u.branch,u.manages_stock FROM users u JOIN sessions s ON s.user_id=u.id
    WHERE s.token=? AND s.expires>? AND u.active=1`, hash, now());
  if (!user) fail('unauthorized', 401);
  return { user, hash };
}

async function saveUser(db, data, bootstrap = false) {
  const login = loginName(data.login);
  const name = field(data.name);
  const role = bootstrap ? 'admin' : field(data.role);
  const branch = bootstrap ? 'sa' : field(data.branch);
  const password = typeof data.password === 'string' ? data.password : '';
  if (!roles.includes(role) || password.length === 0 || password.length > 128) fail('invalid_account');
  found(await one(db, 'SELECT id FROM branches WHERE id=?', branch));
  const city = field(data.city, 100, false);
  const mobile = phone(data.phone);
  const userId = id();
  const stores = role === 'technician' && Array.isArray(data.stores) ? [...new Set(data.stores)] : [];
  if (role === 'technician' && (!stores.length || stores.length > 12)) fail('invalid_stores');
  for (const store of stores) found(await one(db, 'SELECT id FROM stores WHERE id=? AND branch=?', field(store), branch));
  const salt = id();
  const hash = await passwordHash(password, salt);
  const managesStock = role === 'technician' && data.managesStock === true;
  const values = [userId, login, name, role, branch, city, mobile, salt, hash, Number(managesStock)];
  const statements = [query(db, `INSERT INTO users(id,login,name,role,branch,city,phone,salt,password,manages_stock)
    SELECT ?,?,?,?,?,?,?,?,?,?${bootstrap ? ' WHERE NOT EXISTS (SELECT 1 FROM users)' : ''}`, ...values)];
  if (role === 'technician') statements.push(
    query(db, "INSERT INTO warehouses(id,name,branch,kind,owner) VALUES(?,?,?,'custody',?)", `tech-${userId}`, `عهدة ${name}`, branch, userId),
    ...stores.map(store => query(db, 'INSERT INTO user_stores(user_id,store) VALUES(?,?)', userId, store))
  );
  const result = await db.batch(statements);
  if (!result[0].meta.changes) fail('already_setup', 409);
  return { id: userId };
}

async function signIn(request, db, data) {
  const login = loginName(data.login);
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const key = await digest(ip);
  const attempt = await one(db, `INSERT INTO attempts(key,count,expires) VALUES(?,1,?)
    ON CONFLICT(key) DO UPDATE SET count=CASE WHEN expires<=? THEN 1 ELSE count+1 END,
    expires=CASE WHEN expires<=? THEN excluded.expires ELSE expires END RETURNING count`, key, now()+900, now(), now());
  if (attempt.count > 30) fail('rate_limited', 429);
  const user = await one(db, 'SELECT * FROM users WHERE login=? AND active=1', login);
  const password = typeof data.password === 'string' ? data.password : '';
  if (password.length > 128) fail('bad_login', 401);
  const hash = await passwordHash(password, user?.salt ?? 'mihwar-invalid-user');
  if (!user || !same(hash, user.password)) fail('bad_login', 401);
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  await query(db, 'INSERT INTO sessions VALUES(?,?,?)', await digest(token), user.id, now()+ttl).run();
  const response = json({ ok: true });
  response.headers.set('Set-Cookie', cookie(request, token, ttl));
  return response;
}

async function warehouse(db, key) {
  return found(await one(db, 'SELECT * FROM warehouses WHERE id=?', field(key)));
}

async function branchWarehouse(db, branch, service = false) {
  return found(await one(db, `SELECT * FROM warehouses WHERE branch=? AND kind ${service ? "='service'" : "IN ('main','branch')"}`, branch));
}

async function technician(db, key, user) {
  const result = found(await one(db, `SELECT u.id,u.name,u.branch,w.id custody FROM users u JOIN warehouses w ON w.owner=u.id
    WHERE u.id=? AND u.role='technician'`, field(key)));
  within(user, result.branch);
  return result;
}

async function product(db, key, active = true) {
  return found(await one(db, `SELECT * FROM products WHERE id=? ${active ? 'AND active=1' : ''}`, number(key)));
}

async function storeFor(db, key, user) {
  const result = found(await one(db, 'SELECT * FROM stores WHERE id=?', field(key)));
  within(user, result.branch);
  if (user.role === 'technician' && !await one(db, 'SELECT 1 FROM user_stores WHERE user_id=? AND store=?', user.id, result.id)) fail('forbidden', 403);
  return result;
}

async function movement(db, user, event, statements = [], beforeWrite) {
  const eventId = event.id || id();
  const branch = found(await one(db, 'SELECT currency FROM branches WHERE id=?', event.branch));
  if (beforeWrite) await beforeWrite();
  await db.batch([
    ...statements,
    query(db, `INSERT INTO movements(id,reference,kind,branch,product,quantity,source,destination,technician,store,actor,actor_name,currency,details,attachment,original)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    eventId, event.reference || `MHW-${eventId}`, event.kind, event.branch, event.product, event.quantity,
    event.source ?? null, event.destination ?? null, event.technician ?? null, event.store ?? null,
    user.id, user.name, event.currency || branch.currency, JSON.stringify(event.details), event.attachment ?? null, event.original ?? null)
  ]);
  return { id: eventId };
}

async function inventoryAction(env, user, path, data) {
  const db = env.DB;
  if (path === 'issue') {
    if (!user.manages_stock) allow(user, 'admin', 'warehouse');
    const tech = await technician(db, data.technician, user);
    if (!await one(db, 'SELECT id FROM users WHERE id=? AND active=1', tech.id)) fail('inactive_account');
    if (user.manages_stock && tech.id === user.id) fail('invalid_input');
    const source = user.manages_stock ? (await technician(db, user.id, user)).custody : (await branchWarehouse(db, tech.branch)).id;
    return movement(db, user, { kind: 'issue', branch: tech.branch, technician: tech.id, source, destination: tech.custody,
      product: (await product(db, data.product)).id, quantity: number(data.quantity), details: { shipment: field(data.shipment) } });
  }
  if (path === 'install') {
    allow(user, 'admin', 'technician');
    const tech = await technician(db, user.role === 'admin' ? data.technician : user.id, user);
    const store = await storeFor(db, data.store, { ...user, role:'technician', id:tech.id, branch:tech.branch });
    const order = field(data.order, 90, false);
    const mobile = phone(data.phone);
    if (!order && !mobile) fail('order_or_phone');
    const photo = data.photo;
    const maxPhotoSize = env.PHOTOS ? 5_000_000 : 1_500_000;
    if (!photo || typeof photo.arrayBuffer !== 'function' || !photo.size || photo.size > maxPhotoSize) fail('invalid_photo');
    const content = new Uint8Array(await photo.arrayBuffer());
    const signature = [255,216,255].every((byte, index) => content[index] === byte);
    const png = [137,80,78,71,13,10,26,10].every((byte, index) => content[index] === byte);
    const webp = new TextDecoder().decode(content.subarray(0, 12));
    const mime = signature ? 'image/jpeg' : png ? 'image/png' : webp.startsWith('RIFF') && webp.slice(8) === 'WEBP' ? 'image/webp' : '';
    if (!mime) fail('invalid_photo');
    const attachment = id();
    const event = { kind: 'install', branch: store.branch, technician: tech.id, store: store.id,
      product: (await product(db, data.product)).id, quantity: number(data.quantity), source: tech.custody, attachment,
      details: { order, phone: mobile, fee: number(data.fee, 0, 1e12) } };
    if (!env.PHOTOS) {
      return movement(db, user, event, [
        query(db, 'INSERT INTO installation_photos(attachment, mime, content) VALUES(?,?,?)', attachment, mime, content)
      ]);
    }
    let uploaded = false;
    try {
      return await movement(db, user, event, [], async () => {
        await env.PHOTOS.put(attachment, content, { httpMetadata: { contentType: mime } });
        uploaded = true;
      });
    } catch (error) {
      if (uploaded && !await one(db, 'SELECT id FROM movements WHERE attachment=?', attachment)) await env.PHOTOS.delete(attachment);
      throw error;
    }
  }
  if (path === 'returns') {
    allow(user, 'admin', 'technician');
    const tech = await technician(db, user.role === 'admin' ? data.technician : user.id, user);
    const item = await product(db, data.product, false);
    const quantity = number(data.quantity);
    const reference = id();
    const result = await query(db, `INSERT INTO returns(id,technician,product,quantity,reason,branch)
      SELECT ?,?,?,?,?,? WHERE COALESCE((SELECT quantity FROM stock WHERE warehouse=? AND product=?),0)>=?`,
    reference, tech.id, item.id, quantity, field(data.reason, 500), tech.branch, tech.custody, item.id, quantity).run();
    if (!result.meta.changes) fail('insufficient_stock', 409);
    return { id: reference };
  }
  if (path === 'returns/approve') {
    allow(user, 'admin', 'warehouse');
    const row = found(await one(db, 'SELECT * FROM returns WHERE id=?', field(data.id)));
    const tech = await technician(db, row.technician, user);
    const destination = await branchWarehouse(db, row.branch);
    return movement(db, user, { kind: 'return', branch: row.branch, technician: tech.id, source: tech.custody, destination: destination.id,
      product: row.product, quantity: row.quantity, details: { returnId: row.id, reason: row.reason } }, [
      query(db, "UPDATE returns SET status='approved',approved_by=? WHERE id=?", user.id, row.id)
    ]);
  }
  if (path === 'counts') {
    if (!user.manages_stock) allow(user, 'admin', 'warehouse');
    const w = await warehouse(db, data.warehouse);
    within(user, w.branch);
    if (user.manages_stock && w.owner !== user.id) fail('forbidden', 403);
    const item = await product(db, data.product, false);
    const reference = id();
    await query(db, `INSERT INTO counts(id,warehouse,product,expected,actual,created_by)
      VALUES(?,?,?,COALESCE((SELECT quantity FROM stock WHERE warehouse=? AND product=?),0),?,?)`,
    reference, w.id, item.id, w.id, item.id, number(data.actual, 0), user.id).run();
    return { id: reference };
  }
  if (path === 'counts/approve') {
    allow(user, 'admin');
    const row = found(await one(db, 'SELECT * FROM counts WHERE id=?', field(data.id)));
    if (data.decision === 'reject') {
      await query(db, "UPDATE counts SET status='rejected',approved_by=? WHERE id=?", user.id, row.id).run();
      return { id: row.id };
    }
    const w = await warehouse(db, row.warehouse);
    const diff = row.actual-row.expected;
    return movement(db, user, { kind: 'count', branch: w.branch, technician: w.owner, product: row.product, quantity: Math.abs(diff),
      source: diff < 0 ? w.id : null, destination: diff >= 0 ? w.id : null,
      details: { countId: row.id, expected: row.expected, actual: row.actual } }, [
      query(db, "UPDATE counts SET status='approved',approved_by=? WHERE id=?", user.id, row.id)
    ]);
  }
  if (path === 'reverse') {
    allow(user, 'admin');
    const row = found(await one(db, 'SELECT * FROM movements WHERE id=?', field(data.id)));
    if (row.kind === 'reversal') fail('invalid_transition', 409);
    const details = JSON.parse(row.details);
    const statements = [];
    if (details.repairId) {
      const repair = found(await one(db, 'SELECT * FROM repairs WHERE id=?', details.repairId));
      const latest = await one(db, `SELECT m.id FROM movements m
        WHERE json_extract(m.details,'$.repairId')=? AND m.kind<>'reversal'
        AND NOT EXISTS (SELECT 1 FROM movements r WHERE r.original=m.id) ORDER BY m.rowid DESC LIMIT 1`, repair.id);
      if (latest?.id !== row.id) fail('invalid_transition', 409);
      const previous = details.before || { state: 'cancelled', replacement: null, cost: null, destination: null };
      statements.push(query(db, 'UPDATE repairs SET state=?,replacement=?,cost=?,destination=?,version=? WHERE id=?',
        previous.state, previous.replacement, previous.cost, previous.destination, repair.version+1, repair.id));
    }
    return movement(db, user, { kind: 'reversal', reference: row.reference, branch: row.branch, product: row.product,
      quantity: row.quantity, source: row.destination, destination: row.source, technician: row.technician, store: row.store,
      original: row.id, currency: row.currency, details: { originalKind: row.kind, reason: field(data.reason, 500), originalDetails: details } }, statements);
  }
  fail('not_found', 404);
}

async function repairAction(db, user, path, data) {
  allow(user, 'admin', 'maintenance');
  if (path === 'repairs') {
    const store = await storeFor(db, data.store, user);
    const order = field(data.order, 90);
    const linked = await one(db, 'SELECT order_date FROM orders WHERE store=? AND order_no=?', store.id, order);
    const orderDate = linked?.order_date || date(data.orderDate);
    const today = new Date().toISOString().slice(0,10);
    const expiry = new Date(orderDate);
    expiry.setUTCFullYear(expiry.getUTCFullYear()+2);
    if (expiry.getUTCMonth() !== new Date(orderDate).getUTCMonth()) expiry.setUTCDate(0);
    if (orderDate > today || expiry.toISOString().slice(0,10) < today) fail('out_of_warranty', 409);
    const repairId = id();
    const item = await product(db, data.product, false);
    const service = await branchWarehouse(db, store.branch, true);
    const problem = field(data.problem, 700);
    const tracking = field(data.tracking);
    return movement(db, user, { kind: 'receive', branch: store.branch, store: store.id, product: item.id,
      quantity: 1, destination: service.id, details: { repairId, order, orderDate, problem, tracking } }, [
      query(db, 'INSERT INTO repairs(id,store,branch,product,order_no,order_date,problem,tracking) VALUES(?,?,?,?,?,?,?,?)',
        repairId, store.id, store.branch, item.id, order, orderDate, problem, tracking)
    ]);
  }
  const repair = found(await one(db, 'SELECT * FROM repairs WHERE id=?', field(data.id)));
  within(user, repair.branch);
  if (repair.state !== 'received') fail('invalid_transition', 409);
  const before = { state: repair.state, replacement: repair.replacement, cost: repair.cost, destination: repair.destination };
  const event = { branch: repair.branch, store: repair.store, product: repair.product, quantity: 1,
    details: { repairId: repair.id, order: repair.order_no, before } };
  const service = await branchWarehouse(db, repair.branch, true);
  const main = await branchWarehouse(db, repair.branch);
  let { state, replacement, cost, destination } = repair;
  if (path === 'repairs/replace') {
    if (replacement) fail('already_processed', 409);
    event.kind = 'replacement';
    event.source = main.id;
    event.product = (await product(db, data.product)).id;
    event.id = id();
    replacement = event.id;
    event.details.warrantyExpense = true;
    event.details.companyOwnsOriginal = true;
  } else {
    const outcome = field(data.outcome);
    if (!['customer','stock','factory'].includes(outcome) || (outcome === 'customer' && replacement)) fail('invalid_transition', 409);
    state = outcome;
    event.kind = `repair_${outcome}`;
    event.source = service.id;
    if (outcome === 'stock') event.destination = main.id;
    if (outcome === 'factory') {
      cost = number(data.cost, 0, 1e12);
      destination = 'CN';
      event.details.cost = cost;
      event.details.country = destination;
    }
  }
  return movement(db, user, event, [query(db, 'UPDATE repairs SET state=?,replacement=?,cost=?,destination=?,version=? WHERE id=?',
    state, replacement, cost, destination, repair.version+1, repair.id)]);
}

async function state(db, user) {
  const admin = user.role === 'admin';
  const tech = user.role === 'technician';
  const scope = admin ? [] : [tech ? user.id : user.branch];
  const branches = await all(db, 'SELECT * FROM branches ORDER BY id');
  const stores = await all(db, `SELECT * FROM stores ${admin ? '' : tech ? 'WHERE id IN (SELECT store FROM user_stores WHERE user_id=?)' : 'WHERE branch=?'} ORDER BY name`, ...scope);
  const warehouseScope = admin ? '1=1' : tech ? 'w.owner=?' : user.role === 'maintenance' ? "w.branch=? AND w.kind='service'" : 'w.branch=?';
  const warehouses = await all(db, `SELECT w.* FROM warehouses w WHERE ${warehouseScope} ORDER BY w.kind,w.name`, ...scope);
  const stock = await all(db, `SELECT s.*,w.name warehouse_name,w.kind,w.owner,w.branch,p.name product_name,p.sku,b.currency
    FROM stock s JOIN warehouses w ON w.id=s.warehouse JOIN products p ON p.id=s.product JOIN branches b ON b.id=w.branch
    WHERE ${warehouseScope} AND s.quantity>0 ORDER BY w.name,p.name`, ...scope);
  const products = await all(db, 'SELECT id,sku,name,active,EXISTS(SELECT 1 FROM product_photos WHERE product=products.id) has_photo FROM products ORDER BY name');
  const technicians = user.manages_stock ? await all(db, `SELECT u.id,u.name FROM users u
    JOIN warehouses w ON w.owner=u.id WHERE u.role='technician' AND u.active=1 AND u.branch=? AND u.id<>? ORDER BY u.name`, user.branch, user.id) :
    ['admin','warehouse'].includes(user.role) ? await all(db, `SELECT u.id,u.name,u.city,u.phone,u.active,u.branch,u.manages_stock,w.id custody,
    (SELECT group_concat(s.name,'، ') FROM user_stores a JOIN stores s ON s.id=a.store WHERE a.user_id=u.id) store_names
    FROM users u JOIN warehouses w ON w.owner=u.id WHERE u.role='technician' ${admin ? '' : 'AND u.branch=?'} ORDER BY u.name`, ...scope) : [];
  const accounts = admin ? await all(db, 'SELECT id,login,name,role,branch,active,city,phone,manages_stock FROM users ORDER BY name') : [];
  const returns = user.role === 'maintenance' ? [] : await all(db, `SELECT r.*,u.name technician_name,p.name product_name,p.sku
    FROM returns r JOIN users u ON u.id=r.technician JOIN products p ON p.id=r.product
    ${admin ? '' : tech ? 'WHERE r.technician=?' : 'WHERE r.branch=?'} ORDER BY r.created_at DESC`, ...scope);
  const counts = user.manages_stock || ['admin','warehouse'].includes(user.role) ? await all(db, `SELECT c.*,w.name warehouse_name,p.name product_name,p.sku
    FROM counts c JOIN warehouses w ON w.id=c.warehouse JOIN products p ON p.id=c.product
    WHERE ${warehouseScope} ORDER BY c.created_at DESC`, ...scope) : [];
  const repairs = ['admin','maintenance'].includes(user.role) ? await all(db, `SELECT r.*,p.name product_name,s.name store_name,b.currency
    FROM repairs r JOIN products p ON p.id=r.product JOIN stores s ON s.id=r.store JOIN branches b ON b.id=r.branch
    ${admin ? '' : 'WHERE r.branch=?'} ORDER BY r.created_at DESC`, ...scope) : [];
  return { user, branches, stores, warehouses, stock, products, technicians, accounts, returns, counts, repairs };
}

async function report(db, user, url) {
  const from = url.searchParams.get('from') || '';
  const to = url.searchParams.get('to') || '';
  const technicianId = url.searchParams.get('technician') || '';
  const storeId = url.searchParams.get('store') || '';
  const kind = url.searchParams.get('kind') || '';
  const limit = number(url.searchParams.get('limit') ?? 100, 1, 200);
  const offset = number(url.searchParams.get('offset') ?? 0, 0);
  const scope = user.role === 'admin' ? '1=1' : user.role === 'technician' ? 'm.technician=?' : 'm.branch=?';
  const args = user.role === 'admin' ? [] : [user.role === 'technician' ? user.id : user.branch];
  const clauses = [scope];
  if (user.manages_stock) {
    clauses[0] = '(m.technician=? OR EXISTS (SELECT 1 FROM warehouses w WHERE w.owner=? AND w.id IN (m.source,m.destination)))';
    args.push(user.id);
  }
  if (user.role === 'maintenance') clauses.push("(m.kind IN ('receive','replacement','repair_customer','repair_stock','repair_factory') OR (m.kind='reversal' AND json_type(m.details,'$.originalDetails.repairId') IS NOT NULL))");
  if (from) { clauses.push("m.created_at>=datetime(?,'-3 hours')"); args.push(date(from)); }
  if (to) { clauses.push("m.created_at<=datetime(?,'-3 hours')"); args.push(`${date(to)} 23:59:59`); }
  if (technicianId) { clauses.push('m.technician=?'); args.push(field(technicianId)); }
  if (storeId) { clauses.push('m.store=?'); args.push(field(storeId)); }
  if (kind) { clauses.push('m.kind=?'); args.push(field(kind)); }
  const active = 'NOT EXISTS (SELECT 1 FROM movements r WHERE r.original=m.id)';
  const where = clauses.join(' AND ');
  const rows = await all(db, `SELECT m.*,p.name product_name,p.sku,s.name store_name,u.name technician_name,src.name source_name,dst.name destination_name,
    NOT (${active}) reversed FROM movements m JOIN products p ON p.id=m.product LEFT JOIN stores s ON s.id=m.store
    LEFT JOIN users u ON u.id=m.technician LEFT JOIN warehouses src ON src.id=m.source LEFT JOIN warehouses dst ON dst.id=m.destination
    WHERE ${where} ORDER BY m.created_at DESC,m.rowid DESC LIMIT ? OFFSET ?`, ...args, limit+1, offset);
  const canSeeOrder = ['admin','technician','maintenance'].includes(user.role);
  const movements = rows.slice(0,limit).map(row => ({ ...row, details: canSeeOrder ? JSON.parse(row.details) : redactDetails(JSON.parse(row.details)) }));
  const totals = await all(db, `SELECT m.currency,COUNT(*) jobs,SUM(m.quantity) pieces,SUM(COALESCE(json_extract(m.details,'$.fee'),0)) amount
    FROM movements m WHERE ${where} AND m.kind='install' AND ${active} GROUP BY m.currency`, ...args);
  let unlinked = [];
  let missing = [];
  if (user.role === 'admin') {
    unlinked = await all(db, `SELECT m.id,m.created_at,m.store,s.name store_name,json_extract(m.details,'$.order') order_no,
      json_extract(m.details,'$.phone') phone,u.name technician_name FROM movements m JOIN stores s ON s.id=m.store JOIN users u ON u.id=m.technician
      WHERE ${where} AND m.kind='install' AND ${active} AND NOT EXISTS (
        SELECT 1 FROM orders o WHERE o.store=m.store AND o.order_no=json_extract(m.details,'$.order'))
      ORDER BY m.created_at DESC`, ...args);
    missing = await all(db, `SELECT o.*,s.name store_name FROM orders o JOIN stores s ON s.id=o.store
      WHERE o.requires_install=1 AND (?='' OR o.store=?) AND (?='' OR o.order_date>=?) AND (?='' OR o.order_date<=?)
      AND NOT EXISTS (SELECT 1 FROM movements m WHERE m.kind='install' AND m.store=o.store
        AND json_extract(m.details,'$.order')=o.order_no AND ${active}) ORDER BY o.order_date DESC`, storeId,storeId,from,from,to,to);
  }
  return { movements, totals, unlinked, missing, more: rows.length > limit };
}

function redactDetails(details) {
  const { phone, order, originalDetails, ...visible } = details;
  if (originalDetails) visible.originalDetails = redactDetails(originalDetails);
  return visible;
}

async function adminAction(db, env, user, path, data) {
  allow(user, 'admin');
  if (path === 'directory/save') {
    const type=field(data.type), name=field(data.name);
    if (type==='store') {
      if (data.id) await query(db,'UPDATE stores SET name=? WHERE id=?',name,field(data.id)).run();
      else await query(db,'INSERT INTO stores(id,name,branch) VALUES(?,?,?)',id(),name,field(data.branch)).run();
    } else if (type==='warehouse') {
      if (data.id) await query(db,'UPDATE warehouses SET name=? WHERE id=?',name,field(data.id)).run();
      else await query(db,"INSERT INTO warehouses(id,name,branch,kind) VALUES(?,?,?,'odoo')",id(),name,field(data.branch)).run();
    } else fail('invalid_input');
    return {ok:true};
  }
  if (path === 'directory/delete') {
    const key=field(data.id);
    if (data.type==='store') await query(db,'DELETE FROM stores WHERE id=?',key).run();
    else if (data.type==='warehouse') {
      const w=await warehouse(db,key);
      if (w.kind!=='odoo') fail('required_warehouse',409);
      await query(db,'DELETE FROM warehouses WHERE id=?',key).run();
    } else fail('invalid_input');
    return {ok:true};
  }
  if (path === 'products/save') {
    const sku = field(data.sku,100), name = field(data.name);
    const ops=[];
    if (data.id) {
      const item=await product(db,data.id,false);
      ops.push(query(db,'INSERT OR IGNORE INTO product_overrides(id,original_sku) VALUES(?,?)',item.id,item.sku),
        query(db,'UPDATE products SET name=?,sku=?,active=? WHERE id=?',name,sku,data.active==='0'?0:1,item.id));
    } else ops.push(query(db,'INSERT INTO products(id,sku,name,active) SELECT MAX(50000000,COALESCE(MAX(id),0))+1,?,?,? FROM products',sku,name,data.active==='0'?0:1));
    if (data.image) {
      const jpeg=data.image;
      if(typeof jpeg!=='string'||jpeg.length>400000||!jpeg.startsWith('/9j/')||!/^[A-Za-z0-9+/]+={0,2}$/.test(jpeg)) fail('invalid_photo');
      try { atob(jpeg); } catch { fail('invalid_photo'); }
      ops.push(query(db,'INSERT OR REPLACE INTO product_photos(product,jpeg) SELECT id,? FROM products WHERE sku=?',jpeg,sku));
    }
    await db.batch(ops);
    return one(db,'SELECT id FROM products WHERE sku=?',sku);
  }
  if (path === 'products/delete') {
    const item = await product(db,data.id,false);
    await db.batch([query(db,'INSERT OR IGNORE INTO product_overrides(id,original_sku) VALUES(?,?)',item.id,item.sku),
      query(db,'UPDATE products SET active=0 WHERE id=?',item.id)]);
    return { ok:true };
  }
  if (path === 'records/edit') {
    const row = found(await one(db,'SELECT * FROM movements WHERE id=?',field(data.id)));
    if (!['install','issue','return'].includes(row.kind)) fail('invalid_transition',409);
    const details = JSON.parse(row.details);
    const reason = field(data.reason,500);
    if (row.kind==='install') {
      details.order=field(data.order,90,false); details.phone=phone(data.phone);
      if (!details.order && !details.phone) fail('order_or_phone');
      details.fee=number(data.fee,0,1e12);
    }
    if (row.kind==='issue') details.shipment=field(data.shipment);
    if (row.kind==='return') details.reason=field(data.returnReason,500);
    const undo=query(db,`INSERT INTO movements(id,reference,kind,branch,product,quantity,source,destination,technician,store,actor,actor_name,currency,details,original)
      VALUES(?,?,'reversal',?,?,?,?,?,?,?,?,?,?,?,?)`,id(),row.reference,row.branch,row.product,row.quantity,row.destination,row.source,row.technician,row.store,
      user.id,user.name,row.currency,JSON.stringify({reason,originalKind:row.kind,originalDetails:JSON.parse(row.details)}),row.id);
    const corrected = await movement(db,user,{ ...row,id:id(),original:null,quantity:number(data.quantity),details },[undo]);
    return corrected;
  }
  if (path === 'returns/cancel') {
    found(await one(db,'SELECT id FROM returns WHERE id=?',field(data.id)));
    await query(db,"UPDATE returns SET status='cancelled',approved_by=? WHERE id=?",user.id,data.id).run();
    return {ok:true};
  }
  if (path === 'accounts') return saveUser(db, data);
  if (path === 'accounts/edit') {
    const account = found(await one(db, 'SELECT * FROM users WHERE id=?', field(data.id)));
    if (account.id === user.id && data.active === false) fail('forbidden', 403);
    const password = typeof data.password === 'string' ? data.password : '';
    if (password.length > 128) fail('invalid_account');
    const salt = password ? id() : account.salt;
    const managesStock = data.managesStock === undefined ? account.manages_stock :
      Number(account.role === 'technician' && data.managesStock === true);
    await db.batch([
      query(db, 'UPDATE users SET name=?,city=?,phone=?,active=?,salt=?,password=?,manages_stock=? WHERE id=?', field(data.name??account.name),field(data.city??account.city,100,false),phone(data.phone??account.phone), data.active === false ? 0 : 1,
        salt, password ? await passwordHash(password,salt) : account.password, managesStock, account.id),
      query(db, 'DELETE FROM sessions WHERE user_id=?', account.id)
    ]);
    return { ok: true };
  }
  if (path === 'currency') {
    await query(db, "UPDATE branches SET currency=? WHERE id='sy'", data.currency === 'SYP' ? 'SYP' : 'USD').run();
    return { ok: true };
  }
  if (path === 'orders') {
    if (!Array.isArray(data.rows) || !data.rows.length || data.rows.length > 100) fail('invalid_input');
    const store = await storeFor(db, data.store, user);
    await db.batch(data.rows.map(row => query(db, `INSERT INTO orders(store,order_no,order_date,requires_install) VALUES(?,?,?,?)
      ON CONFLICT(store,order_no) DO UPDATE SET order_date=excluded.order_date,requires_install=excluded.requires_install`,
    store.id, field(row.order, 90), date(row.date), row.required === false ? 0 : 1)));
    return { imported: data.rows.length };
  }
  if (path === 'odoo/map') {
    const w = await warehouse(db, data.warehouse);
    const location = number(data.location);
    await db.batch([
      query(db, "DELETE FROM warehouses WHERE kind='odoo' AND odoo_id=? AND NOT EXISTS (SELECT 1 FROM movements WHERE source=warehouses.id OR destination=warehouses.id) AND NOT EXISTS (SELECT 1 FROM counts WHERE warehouse=warehouses.id)", location),
      query(db, 'UPDATE warehouses SET odoo_id=? WHERE id=?', location, w.id)
    ]);
    return { ok: true };
  }
  if (path === 'odoo/catalog') return syncCatalog(env);
  fail('not_found', 404);
}

async function api(request, env, ctx, url) {
  const db = env.DB;
  const path = url.pathname.slice(5);
  const post = request.method === 'POST';
  if (post && request.headers.get('Origin') !== url.origin) fail('forbidden', 403);
  if (request.method === 'GET' && path === 'setup') return json({ needed: !await one(db, 'SELECT id FROM users LIMIT 1') });
  if (post && Number(request.headers.get('Content-Length')) > 5_300_000) fail('invalid_input', 413);
  if (post && ['setup','login'].includes(path)) {
    const data = await request.json();
    if (path === 'login') return signIn(request, db, data);
    if (!env.SETUP_TOKEN || typeof data.token !== 'string' || !same(data.token, env.SETUP_TOKEN)) fail('forbidden', 403);
    return json(await saveUser(db, data, true), 201);
  }
  const { user, hash } = await userFor(request, db);
  if (post && path === 'account/password') {
    const {current, password} = await request.json();
    if (typeof password !== 'string' || password.length === 0 || password.length > 128) fail('invalid_account');
    if (typeof current !== 'string' || current.length > 128) fail('wrong_password', 400);
    const account = found(await one(db, 'SELECT password,salt FROM users WHERE id=?', user.id));
    if (!same(await passwordHash(current, account.salt), account.password)) fail('wrong_password', 400);
    const salt = id();
    const updated = await passwordHash(password, salt);
    const [change] = await db.batch([
      query(db, 'UPDATE users SET salt=?,password=? WHERE id=? AND password=?', salt, updated, user.id, account.password),
      query(db, 'DELETE FROM sessions WHERE user_id=? AND token<>? AND EXISTS (SELECT 1 FROM users WHERE id=? AND salt=?)', user.id, hash, user.id, salt)
    ]);
    if (!change.meta.changes) fail('wrong_password', 409);
    return json({ok:true});
  }
  if (post && path === 'logout') {
    await query(db, 'DELETE FROM sessions WHERE token=?', hash).run();
    const response = json({ ok: true });
    response.headers.set('Set-Cookie', cookie(request, '', 0));
    return response;
  }
  if (!post && request.method === 'GET') {
    if (path.startsWith('product-photo/')) {
      const row=found(await one(db,'SELECT jpeg FROM product_photos WHERE product=?',number(path.slice('product-photo/'.length))));
      return new Response(Uint8Array.from(atob(row.jpeg),c=>c.charCodeAt(0)),{headers:{'Content-Type':'image/jpeg','Cache-Control':'private, no-cache','X-Content-Type-Options':'nosniff'}});
    }
    if (path === 'state') return json(await state(db, user));
    if (path === 'report') return json(await report(db, user, url));
    if (path === 'odoo') {
      allow(user,'admin');
      return json(await integrationStatus(env));
    }
    if (path.startsWith('photo/')) {
      const attachment = path.slice(6);
      const event = found(await one(db, 'SELECT technician FROM movements WHERE attachment=?', attachment));
      if (user.role !== 'admin' && (user.role !== 'technician' || event.technician !== user.id)) fail('forbidden', 403);
      const photo = await one(db, 'SELECT mime,content FROM installation_photos WHERE attachment=?', attachment);
      const object = photo
        ? { body: new Uint8Array(photo.content), httpMetadata: { contentType: photo.mime } }
        : found(await env.PHOTOS?.get(attachment));
      return new Response(object.body, { headers: { 'Content-Type': object.httpMetadata.contentType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
    }
  }
  if (!post) fail('not_found', 404);
  if (path === 'odoo/retry') {
    allow(user,'admin');
    await query(db, 'UPDATE outbox SET retry_at=0 WHERE sent_at IS NULL AND error IS NOT NULL').run();
    const result = await drainOdoo(env);
    return json(result);
  }
  const data = path === 'install' ? Object.fromEntries(await request.formData()) : await request.json();
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail('invalid_input');
  let result;
  if (['issue','install','returns','returns/approve','counts','counts/approve','reverse'].includes(path)) result = await inventoryAction(env, user, path, data);
  else if (['repairs','repairs/replace','repairs/finish'].includes(path)) result = await repairAction(db, user, path, data);
  else {
    const saved = await adminAction(db, env, user, path, data);
    if (path === 'records/edit') ctx.waitUntil(drainOdoo(env));
    return json(saved);
  }
  ctx.waitUntil(drainOdoo(env).catch(() => console.error('odoo_queue_failed')));
  return json(result, 201);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await api(request, env, ctx, url);
    } catch (error) {
      if (error.status) return json({ error: error.message }, error.status);
      if (error instanceof SyntaxError) return json({ error: 'invalid_input' }, 400);
      const conflict = ['insufficient_stock','stale_count','already_processed'].find(code => error.message.includes(code));
      if (conflict) return json({ error: conflict }, 409);
      if (error.message.includes('UNIQUE constraint')) return json({ error: 'duplicate' }, 409);
      if (error.message.includes('FOREIGN KEY constraint')) return json({ error: 'record_in_use' }, 409);
      console.error('request_failed', request.method, url.pathname.split('/').slice(0,3).join('/'), error.name);
      return json({ error: 'server_error' }, 500);
    }
  },
  scheduled(_event, env, ctx) {
    ctx.waitUntil(Promise.all([drainOdoo(env), query(env.DB, 'DELETE FROM sessions WHERE expires<=?', now()).run(),
      query(env.DB, 'DELETE FROM attempts WHERE expires<=?', now()).run()]));
  }
};
