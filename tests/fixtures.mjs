import {client} from '../scripts/local.mjs';
const demoPassword='Mihwar-demo-2026!';
const setupToken='mihwar-local-demo';
export const accounts = {
  admin:{ login:'admin',name:'أحمد',role:'admin',password:demoPassword },
  warehouse:{ login:'warehouse',name:'سامر',role:'warehouse',password:demoPassword,branch:'sa' },
  technician:{ login:'technician',name:'خالد',role:'technician',password:demoPassword,branch:'sa',city:'الرياض',phone:'0500000000',stores:['birq','micro','shahin'] },
  maintenance:{ login:'maintenance',name:'رامي',role:'maintenance',password:demoPassword,branch:'sa' }
};

async function check(responsePromise) {
  const response = await responsePromise;
  const result = await response.json();
  if (!response.ok) throw Error(JSON.stringify(result));
  return result;
}

export function photoForm(data) {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jLk0AAAAASUVORK5CYII=','base64');
  const form = new FormData();
  for (const [key,value] of Object.entries(data)) form.set(key,String(value));
  form.set('photo',new Blob([png],{ type:'image/png' }),'offline-test.png');
  return form;
}

export async function seed(env, database) {
  if (database.prepare('SELECT 1 FROM users LIMIT 1').get()) return;
  const admin = client(env);
  await check(admin('setup',{ ...accounts.admin,token:env.SETUP_TOKEN }));
  await check(admin('login',accounts.admin));
  for (const profile of Object.values(accounts).slice(1)) await check(admin('accounts',profile));
  database.exec(`INSERT INTO products VALUES
    (1,'S20-DEMO','جهاز تتبّع S20',1),(2,'A229-DEMO','داش كام A229 Pro',1),
    (3,'K30-DEMO','جهاز تتبّع K30',1),(4,'CABLE-DEMO','وصلة تركيب',1)`);
  for (const [product,actual] of [[1,22],[2,12],[3,18],[4,35]]) {
    const count = await check(admin('counts',{ warehouse:'sa-main',product,actual }));
    await check(admin('counts/approve',count));
  }
  const { technicians } = await check(admin('state'));
  const technician = technicians[0].id;
  await check(admin('issue',{ technician,product:1,quantity:8,shipment:'DEMO-1001' }));
  await check(admin('issue',{ technician,product:4,quantity:6,shipment:'DEMO-1002' }));
  const tech = client(env);
  await check(tech('login',accounts.technician));
  const currentDate = new Date().toISOString().slice(0,10);
  await check(admin('orders',{ store:'birq',rows:[{ order:'100245',date:currentDate },{ order:'100248',date:currentDate }] }));
  await check(tech('install',photoForm({ store:'birq',product:1,quantity:1,fee:7500,order:'100245' })));
  await check(tech('returns',{ product:4,quantity:1,reason:'قطعة احتياطية ما تم استخدامها' }));
  await check(admin('repairs',{ store:'micro',product:2,order:'100121',orderDate:currentDate,problem:'توقف التسجيل بعد التشغيل',tracking:'DEMO-RMA-21' }));
  database.exec('DELETE FROM sessions; DELETE FROM attempts;');
}

