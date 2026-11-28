/* Relay giua dien thoai <-> TV Samsung. Vercel Edge Function + Upstash Redis (REST).
 * Dien thoai goi /api/...  -> xep hang doi cho TV -> TV lay ve, xu ly, tra loi -> tra cho dien thoai.
 * TV goi /api/_tv/poll va /api/_tv/answer. Khoa Redis = SHA-256(token), token nam trong ma QR. */
export const config = { runtime: 'edge' };

const URL_ = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const TOK_ = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
let blpopBad = false;               // Neu Upstash khong ho tro BLPOP qua REST: chuyen sang hoi vong

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Device, X-Remote-Heartbeat, Idempotency-Key', 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS' };
const JH = Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, CORS);
const reply = (status, obj) => new Response(JSON.stringify(obj), { status, headers: JH });
const err = (status, code, message) => reply(status, { error: { code, message } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function redis(commands) {            // pipeline
  const r = await fetch(URL_ + '/pipeline', {
    method: 'POST', headers: { Authorization: 'Bearer ' + TOK_ }, body: JSON.stringify(commands)
  });
  const j = await r.json();
  if (!Array.isArray(j)) throw new Error((j && j.error) || 'redis');
  return j.map((x) => { if (x.error) throw new Error(x.error); return x.result; });
}
async function one(cmd) { return (await redis([cmd]))[0]; }

/** Cho den khi co phan tu trong list (toi da secs giay). Tra ve chuoi hoac null. */
async function popWait(key, secs) {
  if (!blpopBad) {
    try {
      const r = await one(['BLPOP', key, String(secs)]);
      return r ? r[1] : null;
    } catch (e) { blpopBad = true; }
  }
  const end = Date.now() + secs * 1000;
  do {
    const v = await one(['LPOP', key]);
    if (v) return v;
    await sleep(350);
  } while (Date.now() < end);
  return null;
}

async function keyOf(token) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('ytv:' + token));
  return Array.from(new Uint8Array(d)).slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}
function rid() { return Array.from(crypto.getRandomValues(new Uint8Array(8))).map((b) => b.toString(16).padStart(2, '0')).join(''); }

export default async function handler(req) {
  if (!URL_ || !TOK_) return err(500, 'NO_REDIS', 'Chua noi Upstash Redis voi du an Vercel (Storage > Upstash Redis)');
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const u = new URL(req.url);
  const path = u.pathname;
  const auth = req.headers.get('authorization') || '';
  const token = auth.indexOf('Bearer ') === 0 ? auth.slice(7).trim() : '';
  if (token.length < 16 || token.length > 128) return err(403, 'UNAUTHORIZED', 'Chua ket noi. Hay quet lai ma QR tren TV.');
  const key = await keyOf(token);
  const qk = 'q:' + key;

  /* ---- TV ---- */
  if (path === '/api/_tv/poll') {
    let pb = {}; try { pb = await req.json(); } catch (e) { /* khong co body */ }
    const first = await popWait(qk, pb && pb.quick ? 1 : 8);
    const out = [];
    if (first) {
      out.push(first);
      const more = await one(['LPOP', qk, '19']).catch(() => null);
      if (Array.isArray(more)) for (const m of more) out.push(m);
    }
    return reply(200, { reqs: out.map((s) => { try { return JSON.parse(s); } catch (e) { return null; } }).filter(Boolean) });
  }
  if (path === '/api/_tv/answer' && req.method === 'POST') {
    let b; try { b = await req.json(); } catch (e) { return err(400, 'BAD_JSON', 'bad'); }
    if (!b || !/^[0-9a-f]{16}$/.test(String(b.id))) return err(400, 'BAD_ID', 'bad');
    const ak = 'a:' + key + ':' + b.id;
    await redis([['RPUSH', ak, JSON.stringify({ status: b.status || 200, json: b.json || {} })], ['EXPIRE', ak, '30']]);
    return reply(200, { ok: true });
  }

  /* ---- Dien thoai: chuyen lenh cho TV ---- */
  let body = null;
  if (req.method === 'POST') { try { body = await req.json(); } catch (e) { body = {}; } }
  const id = rid();
  const q = {};
  u.searchParams.forEach((v, k) => { q[k] = v; });
  const hdr = {};
  ['x-device', 'idempotency-key', 'x-remote-heartbeat'].forEach((h) => { const v = req.headers.get(h); if (v != null) hdr[h] = v; });
  const payload = JSON.stringify({ id, t: Date.now(), method: req.method, path, query: q, headers: hdr, body });
  if (payload.length > 60000) return err(413, 'TOO_LARGE', 'Yeu cau qua lon');
  await redis([['RPUSH', qk, payload], ['LTRIM', qk, '-60', '-1'], ['EXPIRE', qk, '120']]);
  const ans = await popWait('a:' + key + ':' + id, 12);
  if (!ans) return err(504, 'TV_OFFLINE', 'TV khong phan hoi. Kiem tra TV dang mo app va co mang.');
  let a; try { a = JSON.parse(ans); } catch (e) { return err(502, 'BAD_ANSWER', 'bad'); }
  return reply(a.status || 200, a.json || {});
}
