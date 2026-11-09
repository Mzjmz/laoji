/** T81-05 本机模型上游。只听 127.0.0.1。输出带「合成结果，只验证接线」。 */
import { createServer } from 'node:http';

const host = '127.0.0.1';
const port = Number(process.env.FIXTURE_PORT || 38151);
const LABEL = '合成结果，只验证接线';
// prettier-ignore
const usage = { prompt_tokens: 8, completion_tokens: 8, prompt_tokens_details: { cached_tokens: 0 } };
let chat = 0,
  embed = 0,
  foreign = 0;

function vector() {
  return Array.from({ length: 1024 }, (_, i) => (i % 2 === 0 ? 0.01 : -0.01));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function localAddress(remote) {
  return remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
}
function send(res, status, type, payload = '') {
  if (type) res.writeHead(status, { 'content-type': type });
  else res.writeHead(status);
  res.end(payload);
}

// prettier-ignore
createServer(async (req, res) => {
  if (!localAddress(req.socket.remoteAddress ?? '')) { foreign += 1; send(res, 403); return; }
  const url = new URL(req.url ?? '/', `http://${host}:${port}`);
  if (req.method === 'GET' && url.pathname === '/health') {
    send(res, 200, 'application/json', JSON.stringify({ ok: true, chat, embed, foreign }));
    return;
  }
  if (req.method !== 'POST') { send(res, 404); return; }
  let body = {};
  try { body = JSON.parse(await readBody(req)); } catch { body = {}; }
  if (url.pathname === '/v1/embeddings') {
    embed += 1;
    const input = Array.isArray(body.input) ? body.input : [body.input];
    const data = input.map((_, index) => ({ index, embedding: vector() }));
    send(res, 200, 'application/json', JSON.stringify({ data, usage }));
    return;
  }
  if (url.pathname === '/v1/chat/completions') {
    chat += 1;
    const text = (body.messages ?? []).map((message) => message.content ?? '').join('\n');
    const item = '{"items":[{"title":"T8105-整理接线","content_md":"合成结果，只验证接线","key_points":["接线"],"tags":["t8105"]}]}';
    const content = text.includes('整理成 JSON') ? item : LABEL;
    if (body.stream) {
      const delta = JSON.stringify({ choices: [{ index: 0, delta: { content } }] });
      const done = JSON.stringify({ choices: [{ index: 0, delta: {} }], usage });
      send(res, 200, 'text/event-stream; charset=utf-8', `data: ${delta}\n\ndata: ${done}\n\ndata: [DONE]\n\n`);
      return;
    }
    send(res, 200, 'application/json', JSON.stringify({ choices: [{ message: { role: 'assistant', content } }], usage }));
    return;
  }
  send(res, 404);
}).listen(port, host);
