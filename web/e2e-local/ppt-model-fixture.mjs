/** 本机模型上游。合成结果，只验证接线。只听 127.0.0.1。 */
import { createServer } from 'node:http';

const PORT = Number(process.env.PPT_FIXTURE_PORT || 3475);
const LABEL = '合成结果，只验证接线';
const stats = { chats: 0, streams: 0, embeds: 0, blocked: 0, label: LABEL };
// prettier-ignore
const usage = { prompt_tokens: 8, completion_tokens: 8, prompt_tokens_details: { cached_tokens: 0 } };

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

// prettier-ignore
function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('error', reject);
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (err) { reject(err); }
    });
  });
}

function text(messages) {
  const list = Array.isArray(messages) ? messages : [];
  return list.map((item) => (typeof item?.content === 'string' ? item.content : '')).join('\n');
}

// prettier-ignore
function outline(messages) {
  const found = /pages:\s*(\d+)/.exec(text(messages));
  let pages = Number(found?.[1] ?? 3);
  if (!Number.isInteger(pages)) pages = 3;
  pages = Math.min(30, Math.max(3, pages));
  const rows = [];
  for (let i = 1; i <= pages; i += 1) rows.push({ title: `第${i}页`, points: i === 1 ? [LABEL, '要点二'] : ['要点一', '要点二'] });
  return JSON.stringify(rows);
}

// prettier-ignore
createServer((req, res) => {
  const host = String(req.headers.host ?? '').split(':')[0];
  if (host !== '127.0.0.1' && host !== 'localhost') { stats.blocked += 1; send(res, 403, { error: 'nonlocal' }); return; }
  const path = (req.url ?? '').split('?')[0];
  if (req.method === 'GET' && path === '/health') return send(res, 200, { ok: true, label: LABEL });
  if (req.method === 'GET' && path === '/stats') return send(res, 200, stats);
  if (req.method !== 'POST') return send(res, 404, { error: 'not_found' });
  readJson(req).then((body) => {
    if (path === '/v1/embeddings') {
      stats.embeds += 1;
      const texts = Array.isArray(body.input) ? body.input : [body.input];
      const embedding = Array.from({ length: 1024 }, (_, i) => (i % 2000) / 1000 - 1);
      send(res, 200, { data: texts.map((_, index) => ({ index, embedding })), usage: { prompt_tokens: texts.length, completion_tokens: 0 } });
      return;
    }
    if (path !== '/v1/chat/completions') return send(res, 404, { error: 'not_found' });
    const content = text(body.messages).includes('只输出 JSON 数组') ? outline(body.messages) : LABEL;
    if (body.stream === true) {
      stats.streams += 1;
      const delta = JSON.stringify({ choices: [{ delta: { content } }] });
      const done = JSON.stringify({ choices: [{ delta: {} }], usage });
      send(res, 200, `data: ${delta}\n\ndata: ${done}\n\ndata: [DONE]\n\n`, 'text/event-stream');
      return;
    }
    stats.chats += 1;
    send(res, 200, { choices: [{ message: { role: 'assistant', content } }], usage });
  }).catch(() => send(res, 400, { error: 'bad_json' }));
}).listen(PORT, '127.0.0.1', () => process.stdout.write(`fixture ${PORT}\n`));
