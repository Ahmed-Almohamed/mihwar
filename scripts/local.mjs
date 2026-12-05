import { createServer } from 'node:http';
import { mkdirSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolve, extname } from 'node:path';
import { Readable } from 'node:stream';
import worker from '../src/worker.js';

const root = fileURLToPath(new URL('../',import.meta.url));

const setupToken = crypto.randomUUID();
const mime = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.woff2':'font/woff2', '.txt':'text/plain; charset=utf-8' };
function statement(db, sql, args = []) {
  const prepared = db.prepare(sql);
  const execute = () => ({ meta:{ changes:Number(prepared.run(...args).changes) } });
  return {
    bind: (...values) => statement(db, sql, values),
    run: async () => execute(),
    execute,
    all: async () => ({ results:prepared.all(...args) }),
    first: async () => prepared.get(...args) ?? null
  };
}

export function createEnvironment(dataDirectory = null) {
  if (dataDirectory) mkdirSync(resolve(dataDirectory,'photos'), { recursive:true });
  const database = new DatabaseSync(dataDirectory ? resolve(dataDirectory,'mihwar.sqlite') : ':memory:');
  database.exec('PRAGMA foreign_keys=ON');
  if (!database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get()) {
    database.exec('BEGIN IMMEDIATE');
    try {
      database.exec(readFileSync(resolve(root,'migrations','0001_initial.sql'),'utf8'));
      database.exec('COMMIT');
    } catch (error) { database.exec('ROLLBACK'); throw error; }
  }
  database.exec(readFileSync(resolve(root,'migrations','0002_catalog_overrides.sql'),'utf8'));
  database.exec(readFileSync(resolve(root,'migrations','0003_product_photos.sql'),'utf8'));
  database.exec(readFileSync(resolve(root,'migrations','0004_installation_photos.sql'),'utf8'));
  database.exec('BEGIN IMMEDIATE');
  try {
    if (!database.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name='manages_stock'").get()) {
      database.exec(readFileSync(resolve(root,'migrations','0005_technician_warehouse.sql'),'utf8'));
    }
    database.exec('COMMIT');
  } catch (error) { database.exec('ROLLBACK'); throw error; }
  const db = {
    prepare: sql => statement(database,sql),
    async batch(statements) {
      database.exec('BEGIN IMMEDIATE');
      try {
        const result = statements.map(item => item.execute());
        database.exec('COMMIT');
        return result;
      } catch (error) { database.exec('ROLLBACK'); throw error; }
    }
  };
  const images = new Map();
  const photoPath = key => {
    if (!/^[\da-f-]{36}$/.test(key)) throw Error('invalid photo key');
    return resolve(dataDirectory,'photos',key);
  };
  const photos = {
    async put(key, body, { httpMetadata }) {
      if (!dataDirectory) { images.set(key,{ body,httpMetadata }); return; }
      const path = photoPath(key);
      writeFileSync(path,body);
      writeFileSync(path+'.meta',httpMetadata.contentType);
    },
    async get(key) {
      if (!dataDirectory) return images.get(key);
      const path = photoPath(key);
      try {
        return { body:readFileSync(path),httpMetadata:{ contentType:readFileSync(path+'.meta','utf8') } };
      } catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
    },
    async delete(key) {
      if (!dataDirectory) { images.delete(key); return; }
      const path = photoPath(key);
      rmSync(path,{ force:true }); rmSync(path+'.meta',{ force:true });
    }
  };
  const assets = { async fetch(request) {
    const path = new URL(request.url).pathname;
    const name = path === '/' ? 'index.html' : path.slice(1);
    if (!/^[\w.-]+$/.test(name) || !mime[extname(name)]) return new Response('Not found',{ status:404 });
    const file = resolve(root,'public',name);
    try {
      if (!statSync(file).isFile()) return new Response('Not found',{ status:404 });
      return new Response(await readFile(file),{ headers:{ 'Content-Type':mime[extname(name)],'X-Content-Type-Options':'nosniff' } });
    } catch (error) { if (error.code !== 'ENOENT') throw error; return new Response('Not found',{ status:404 }); }
  } };
  return { env:{ DB:db,PHOTOS:photos,ASSETS:assets,SETUP_TOKEN:setupToken },database };
}

const origin = 'http://127.0.0.1:8789';
export function client(env) {
  let cookie = '';
  return async (path, data) => {
    const headers = { origin,cookie };
    const options = { headers };
    if (data !== undefined) {
      options.method = 'POST';
      if (data instanceof FormData) options.body = data;
      else { options.body = JSON.stringify(data); headers['Content-Type'] = 'application/json'; }
    }
    const response = await worker.fetch(new Request(`${origin}/api/${path}`,options),env,{ waitUntil:()=>{} });
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return response;
  };
}

async function serve() {
  const local = resolve(root,'.wrangler','offline');
  await mkdir(local,{ recursive:true });
  const { env,database } = createEnvironment(local);
  if (!database.prepare('SELECT id FROM users LIMIT 1').get()) console.log('Initial admin setup token:', env.SETUP_TOKEN);
  const port = Number(process.env.MIHWAR_PORT || 8789);
  const lan = process.argv.includes('--lan');
  const privateIp = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/;
  const addresses = Object.values(networkInterfaces()).flat().filter(row=>row.family==='IPv4' && privateIp.test(row.address)).map(row=>row.address);
  const hosts = new Set(['127.0.0.1','localhost',...(lan ? addresses : [])].map(host=>`${host}:${port}`));
  const server = createServer(async (incoming,outgoing) => {
    try {
      if (!hosts.has(incoming.headers.host) || !incoming.url?.startsWith('/') || incoming.url.startsWith('//')) {
        outgoing.writeHead(400).end();
        return;
      }
      const url = new URL(`http://${incoming.headers.host}${incoming.url}`);
      const chunks = [];
      let size = 0;
      for await (const chunk of incoming) {
        size += chunk.length;
        if (size > 5_300_000) { outgoing.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      const headers = new Headers(incoming.headers);
      const request = new Request(url,{ method:incoming.method,headers,
        body:['GET','HEAD'].includes(incoming.method) ? undefined : Buffer.concat(chunks) });
      const response = await worker.fetch(request,env,{ waitUntil:promise=>promise.catch(()=>{}) });
      outgoing.writeHead(response.status,Object.fromEntries(response.headers));
      if (response.body && incoming.method !== 'HEAD') Readable.fromWeb(response.body).pipe(outgoing);
      else outgoing.end();
    } catch {
      if (!outgoing.headersSent) outgoing.writeHead(500,{ 'Content-Type':'application/json' });
      outgoing.end('{"error":"server_error"}');
    }
  });
  server.listen(port,lan ? '0.0.0.0' : '127.0.0.1',()=>{
    console.log(`Mihwar offline · http://127.0.0.1:${port}`);
    if (lan) for (const address of addresses) console.log(`Wi-Fi preview · http://${address}:${port}`);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await serve();
