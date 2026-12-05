import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEnvironment, client } from '../scripts/local.mjs';
import {seed,accounts,photoForm} from './fixtures.mjs';
import { drainOdoo, syncCatalog } from '../src/odoo.js';

async function read(responsePromise, status = 200) {
  const response = await responsePromise;
  const json = await response.json();
  assert.equal(response.status,status,JSON.stringify(json));
  return json;
}

async function setup(context, useD1Photos = false) {
  const { env,database } = createEnvironment();
  context.after(() => database.close());
  if (useD1Photos) delete env.PHOTOS;
  await seed(env,database);
  const login = async role => {
    const call = client(env);
    await read(call('login',accounts[role]));
    return call;
  };
  return { env,database,login };
}

test('administrators can add staff with optional contact details', async context => {
  const { env, login } = await setup(context);
  const admin = await login('admin');
  const warehouse = await login('warehouse');
  const newAdmin = { login:'second-admin', name:'Second administrator', role:'admin', branch:'sa', password:accounts.admin.password };
  await read(warehouse('accounts', newAdmin), 403);
  const createdAdmin = await read(admin('accounts', newAdmin));
  const secondAdmin = client(env);
  await read(secondAdmin('login', newAdmin));
  const technician = { ...newAdmin, login:'new-technician', name:'New technician', role:'technician', stores:['birq'] };
  const createdTech = await read(secondAdmin('accounts', technician));
  const { accounts:staff } = await read(admin('state'));
  assert.equal(staff.find(row => row.id === createdAdmin.id).role, 'admin');
  const tech = staff.find(row => row.id === createdTech.id);
  assert.equal(tech.city, '');
  assert.equal(tech.phone, '');
  await read(admin('accounts/edit', { id:tech.id, city:'Riyadh', phone:'0501234567' }));
  await read(admin('accounts/edit', { id:tech.id, city:'', phone:'' }));
  const updated = (await read(admin('state'))).accounts.find(row => row.id === tech.id);
  assert.equal(updated.city, '');
  assert.equal(updated.phone, '');
});

test('administrator manages products and corrects or voids a posted installation atomically',async context=>{
  const { login,database }=await setup(context);
  const admin=await login('admin'), tech=await login('technician');
  await read(tech('products/save',{name:'sample',sku:'QA'}),403);
  const image=btoa(String.fromCharCode(255,216,255,217));
  const item=await read(admin('products/save',{name:'sample',sku:'QA',image}));
  const photo=await tech('product-photo/'+item.id);
  assert.equal(photo.status,200);
  assert.equal(photo.headers.get('Content-Type'),'image/jpeg');
  assert.deepEqual([...new Uint8Array(await photo.arrayBuffer())],[255,216,255,217]);
  await read(admin('products/save',{...item,name:'edited',sku:'QA2'}));
  await read(admin('products/delete',item));
  assert.equal(database.prepare('SELECT active FROM products WHERE id=?').get(item.id).active,0);
  const { technicians }=await read(admin('state'));
  const job=await read(admin('install',photoForm({technician:technicians[0].id,store:'birq',product:1,quantity:1,fee:100,order:'QA'})),201);
  const edit={...job,quantity:2,order:'QA2',fee:200,reason:'correction'};
  await read(tech('records/edit',edit),403);
  await read(admin('records/edit',{...edit,quantity:9999}),409);
  assert.equal(database.prepare('SELECT count(*) n FROM movements WHERE original=?').get(job.id).n,0);
  const fixed=await read(admin('records/edit',edit));
  assert.equal(database.prepare('SELECT quantity FROM movements WHERE id=?').get(fixed.id).quantity,2);
  await read(admin('reverse',{...fixed,reason:'void'}),201);
  assert.equal(database.prepare('SELECT quantity FROM stock WHERE warehouse=? AND product=1').get(technicians[0].custody).quantity,7);
});

test('technician warehouse issues from its own stock and submits its own counts', async context => {
  const { env, login } = await setup(context);
  const admin = await login('admin');
  const regular = await login('technician');
  const profile = { ...accounts.technician, login:'mobile-warehouse', name:'Mobile warehouse', managesStock:true };
  const holder = await read(admin('accounts', profile));
  const outside = await read(admin('accounts', { ...profile, login:'other-branch', branch:'sy', stores:['syria'] }));
  const mobile = client(env);
  await read(mobile('login', profile));
  const [{ id:recipient }] = (await read(mobile('state'))).technicians;
  const transfer = { technician:recipient, product:1, quantity:2, shipment:'FIELD-01' };
  const { warehouses:[{ id:own }] } = await read(mobile('state'));
  await read(regular('issue', transfer), 403);
  await read(mobile('issue', transfer), 409);
  await read(admin('issue', { ...transfer, technician:holder.id, quantity:4 }), 201);
  await read(mobile('issue', { ...transfer, technician:outside.id }), 403);
  await read(mobile('issue', { ...transfer, technician:holder.id }), 400);
  const sent = await read(mobile('issue', transfer), 201);
  assert.equal((await read(mobile('state'))).stock[0].quantity, 2);
  assert.equal((await read(regular('state'))).stock.find(row => row.product === 1).quantity, 9);
  assert.equal((await read(mobile('report'))).movements.find(row => row.id === sent.id).source, own);
  await read(mobile('install', photoForm({ store:'birq', product:1, quantity:1, fee:0, order:'FIELD-02' })), 201);
  await read(mobile('counts', { warehouse:'sa-main', product:1, actual:1 }), 403);
  const count = await read(mobile('counts', { warehouse:own, product:1, actual:3 }), 201);
  await read(mobile('counts/approve', count), 403);
  await read(admin('counts/approve', count), 201);
  await read(admin('accounts/edit', { id:holder.id, managesStock:false }));
  await read(mobile('login', profile));
  const disabled = await read(mobile('state'));
  assert.equal(disabled.user.manages_stock, 0);
  assert.equal(disabled.stock[0].quantity, 3);
  await read(mobile('issue', transfer), 403);
});

test('only the assigned technician accesses custody, submits installation and reads its photo',async context=>{
  const { login,database } = await setup(context, true);
  const tech = await login('technician');
  const admin = await login('admin');
  const warehouse = await login('warehouse');
  const { stock,user } = await read(tech('state'));
  assert.ok(stock.length && stock.every(row=>row.owner===user.id && row.kind==='custody'));
  await read(tech('issue',{}),403);
  await read(warehouse('counts/approve',{}),403);
  const data = { store:'birq',product:1,quantity:2,fee:18900,phone:'0501234567' };
  assert.equal((await read(tech('install',photoForm({ ...data,store:'zmord' })),403)).error,'forbidden');
  assert.equal((await read(tech('install',photoForm({ ...data,phone:'' })),400)).error,'order_or_phone');
  const { id } = await read(tech('install',photoForm(data)),201);
  const row = database.prepare('SELECT * FROM movements WHERE id=?').get(id);
  assert.equal(database.prepare('SELECT quantity FROM stock WHERE warehouse=? AND product=1').get(row.source).quantity,5);
  const photo = await tech('photo/'+row.attachment);
  assert.equal(photo.headers.get('content-type'),'image/png');
  const stored = database.prepare('SELECT content FROM installation_photos WHERE attachment=?').get(row.attachment);
  assert.deepEqual(new Uint8Array(await photo.arrayBuffer()), stored.content);
  await read(warehouse('photo/'+row.attachment),403);
  const photoCount = database.prepare('SELECT count(*) n FROM installation_photos');
  const beforeFailedInstall = photoCount.get().n;
  assert.equal((await read(tech('install',photoForm({ ...data,quantity:6 })),409)).error,'insufficient_stock');
  assert.equal(photoCount.get().n, beforeFailedInstall);
  const audited = await read(admin('report?kind=install'));
  assert.equal(audited.totals[0].amount,26400);
  assert.ok(audited.unlinked.some(item=>item.id===id));
  assert.ok(audited.missing.some(item=>item.order_no==='100248'));
  await read(admin('reverse',{ id,reason:'تصحيح كمية' }),201);
  assert.equal(database.prepare('SELECT quantity FROM stock WHERE warehouse=? AND product=1').get(row.source).quantity,7);
  const reversal = database.prepare('SELECT * FROM movements WHERE original=?').get(id);
  assert.equal(reversal.reference,row.reference);
  assert.notEqual(reversal.id,row.id);
  assert.equal((await read(admin('reverse',{ id,reason:'مرة أخرى' }),409)).error,'duplicate');
  assert.throws(()=>database.prepare('DELETE FROM movements WHERE id=?').run(id),/immutable_movement/);
});

test('returns and stock counts require approval, including stale and concurrent changes',async context=>{
  const { login,database } = await setup(context);
  const admin = await login('admin');
  const warehouse = await login('warehouse');
  const tech = await login('technician');
  const { technicians,returns } = await read(admin('state'));
  const [profile] = technicians;
  const [request] = returns;
  await read(tech('returns/approve',{ id:request.id }),403);
  const approvals = await Promise.all([warehouse('returns/approve',request),warehouse('returns/approve',request)]);
  assert.deepEqual(approvals.map(r=>r.status).sort(),[201,409]);
  const count = await read(warehouse('counts',{ warehouse:'sa-main',product:1,actual:80 }),201);
  await read(warehouse('issue',{ technician:profile.id,product:1,quantity:1,shipment:'TEST-SHIP' }),201);
  assert.equal((await read(admin('counts/approve',count),409)).error,'stale_count');
  assert.equal(database.prepare('SELECT status FROM counts WHERE id=?').get(count.id).status,'pending');
  await read(admin('counts/approve',{ ...count,decision:'reject' }),201);
  const current = await read(warehouse('counts',{ warehouse:'sa-main',product:1,actual:80 }),201);
  await read(admin('counts/approve',current),201);
  assert.equal(database.prepare("SELECT quantity FROM stock WHERE warehouse='sa-main' AND product=1").get().quantity,80);
});

test('repair replacement is a warranty movement, with factory cost and tie to the original order',async context=>{
  const { login,database } = await setup(context);
  const repair = await login('maintenance');
  const admin = await login('admin');
  const tech = await login('technician');
  await read(tech('repairs',{}),403);
  await read(repair('repairs',{ store:'micro',product:2,order:'123',orderDate:'2020-01-01' }),409);
  const { repairs,warehouses } = await read(repair('state'));
  assert.ok(warehouses.every(row=>row.kind==='service'));
  const [item] = repairs;
  const replacement = await read(repair('repairs/replace',{ id:item.id,product:2 }),201);
  const data = JSON.parse(database.prepare('SELECT details FROM movements WHERE id=?').get(replacement.id).details);
  assert.equal(data.warrantyExpense,true);
  assert.equal(data.companyOwnsOriginal,true);
  await read(repair('repairs/finish',{ id:item.id,outcome:'customer' }),409);
  const finished = await read(repair('repairs/finish',{ id:item.id,outcome:'factory',cost:12500 }),201);
  assert.equal(database.prepare('SELECT cost FROM repairs WHERE id=?').get(item.id).cost,12500);
  await read(admin('reverse',{ id:replacement.id,reason:'لا يمكن قبل عكس النتيجة' }),409);
  await read(admin('reverse',{ id:finished.id,reason:'تعديل نتيجة الصيانة' }),201);
  assert.equal(database.prepare('SELECT state FROM repairs WHERE id=?').get(item.id).state,'received');
});

test('Odoo posts ordered individual events, keeps the ref on reversal and retries with a stable import ID',async context=>{
  const { env,database } = await setup(context);
  Object.assign(env,{ ODOO_URL:'https://odoo.example.test',ODOO_COMPANY_ID:'1',ODOO_API_KEY:'fixture-only' });
  const deliveries = [];
  let reject = true;
  context.mock.method(globalThis,'fetch',async (url,request)=>{
    const body = JSON.parse(request.body);
    if (url.includes('/product.product/')) return Response.json([{ id:7,default_code:'ODOO-A7',display_name:'مزامنة تجريبية',active:true }]);
    if (url.includes('/stock.warehouse/')) return Response.json([{ id:1,name:'Riyadh',lot_stock_id:[101,'Stock'] }]);
    deliveries.push({ url,external:body.data[0][0],payload:JSON.parse(body.data[0][10]) });
    return reject ? Response.json({ ids:false,messages:[{ type:'error' }] }) : Response.json({ ids:[9] });
  });
  database.exec("UPDATE warehouses SET odoo_id=101 WHERE id='sa-main'");
  assert.equal((await syncCatalog(env)).products,1);
  assert.equal((await drainOdoo(env)).error,'odoo_import_rejected');
  database.exec('UPDATE outbox SET retry_at=0');
  reject = false;
  assert.equal((await drainOdoo(env)).sent,3);
  assert.equal(deliveries[0].external,deliveries[1].external);
  assert.equal(deliveries[1].payload.destination.odoo_location_id,101);
  assert.match(deliveries[1].payload.reference,/^MHW-/);
  await drainOdoo(env);
  assert.equal(database.prepare('SELECT COUNT(*) num FROM outbox WHERE sent_at IS NOT NULL').get().num,4);
  assert.equal(database.prepare('SELECT error FROM outbox WHERE sent_at IS NULL ORDER BY seq LIMIT 1').get().error,'odoo_location_unmapped');
});
