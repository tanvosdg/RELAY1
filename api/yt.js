/* Chuyen tiep tim kiem YouTube cho TV (TV bi YouTube chan POST truc tiep -> di vong qua Vercel).
 * TV goi:  POST /api/yt?e=search|browse|next   (Authorization: Bearer <ma ghep TV>, body = JSON gui cho YouTube) */
export const config = { runtime: 'edge' };

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const JH = Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, CORS);
const fail = (status, message) => new Response(JSON.stringify({ error: { message } }), { status, headers: JH });

export default async function handler(req) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return fail(405, 'POST only');
  const auth = req.headers.get('authorization') || '';
  const token = auth.indexOf('Bearer ') === 0 ? auth.slice(7).trim() : '';
  if (token.length < 16 || token.length > 128) return fail(403, 'Chua ket noi');
  const ep = new URL(req.url).searchParams.get('e') || '';
  if (['search', 'browse', 'next'].indexOf(ep) < 0) return fail(400, 'endpoint khong ho tro');
  const body = await req.text();
  let ver = '2.20260105.01.00';
  try { const j = JSON.parse(body); ver = (j.context && j.context.client && j.context.client.clientVersion) || ver; } catch (e) { return fail(400, 'bad json'); }
  try {
    const r = await fetch('https://www.youtube.com/youtubei/v1/' + ep + '?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.6',
        'Origin': 'https://www.youtube.com', 'Referer': 'https://www.youtube.com/',
        'X-YouTube-Client-Name': '1', 'X-YouTube-Client-Version': ver
      },
      body
    });
    return new Response(await r.text(), { status: r.status, headers: JH });
  } catch (e) { return fail(502, 'khong goi duoc YouTube'); }
}
