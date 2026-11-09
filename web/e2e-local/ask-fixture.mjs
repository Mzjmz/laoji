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
let planFailLeft = process.env.PLAN_FAIL_ONCE === '1' ? 1 : 0;
const organizeDelayMs = Number(process.env.ORGANIZE_DELAY_MS || 0);
const QUOTE = '建设离线数仓 4 层模型（ODS/DWD/DWS/ADS）';
function textOf(body) {
  return (body.messages ?? []).map((message) => message.content ?? '').join('\n');
}
function requiredOf(body) {
  const list = body?.response_format?.json_schema?.schema?.required;
  return Array.isArray(list) ? list.filter((item) => typeof item === 'string') : [];
}
// prettier-ignore
function prepBody(name, body) {
  const need = requiredOf(body), text = textOf(body);
  if (name === 'job_analyze') {
    const out = { summary: `${LABEL}。这个岗位要做离线数仓和指标口径。`, skills: [{ name: 'Hive', kind: 'hard', weight: 40 }, { name: 'Spark', kind: 'hard', weight: 30 }, { name: '沟通', kind: 'soft', weight: 30 }], career_paths: [{ track: 'tech_expert', desc: '深耕计算引擎' }, { track: 'biz_expert', desc: '对齐指标口径' }, { track: 'general', desc: '数据质量可迁移' }] };
    if (need.includes('truth')) out.truth = { strengths: [`${LABEL}的优势`], challenges: ['口径容易漂移'], advice: '先对齐指标再谈实现' };
    return out;
  }
  if (name === 'job_plan') {
    const out = { checklist: [{ text: `${LABEL}：补一条指标口径笔记` }] };
    if (need.includes('strategy')) out.strategy = [{ title: '补口径笔记', why: LABEL, action: '去补笔记', follow_up: '口径由谁确认' }];
    return out;
  }
  const id = /<resume id="([^"]+)"/.exec(text)?.[1];
  const evidence = id && text.includes(QUOTE) ? [{ type: 'resume', ref_id: id, quote: QUOTE }] : [];
  return { skills: [{ name: 'Hive', level: 'mastered', evidence }, { name: 'Spark', level: 'partial', evidence: [] }, { name: '沟通', level: 'gap', evidence: [] }] };
}
// prettier-ignore
function outline(text) {
  let pages = Number(/pages:\s*(\d+)/.exec(text)?.[1] ?? 3);
  if (!Number.isInteger(pages)) pages = 3;
  pages = Math.min(30, Math.max(3, pages));
  const rows = [];
  for (let i = 1; i <= pages; i += 1) rows.push({ title: `第${i}页`, points: i === 1 ? [LABEL, '要点二'] : ['要点一', '要点二'] });
  return JSON.stringify(rows);
}
// prettier-ignore
function chatContent(body) {
  const name = body?.response_format?.json_schema?.name;
  if (name === 'job_plan' && planFailLeft > 0) { planFailLeft -= 1; return null; }
  if (name === 'job_analyze' || name === 'job_match' || name === 'job_plan') return JSON.stringify(prepBody(name, body));
  const text = textOf(body);
  if (text.includes('只输出 JSON 数组')) return outline(text);
  if (!text.includes('整理成 JSON')) return LABEL;
  const title = process.env.ORGANIZE_TITLE;
  if (!title) return '{"items":[{"title":"T8105-整理接线","content_md":"合成结果，只验证接线","key_points":["接线"],"tags":["t8105"]}]}';
  return JSON.stringify({ items: [{ title, content_md: LABEL, key_points: ['接线'], tags: ['t8105'] }] });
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
    const content = chatContent(body);
    if (content == null) { send(res, 400, 'application/json', '{"error":"plan_fail_once"}'); return; }
    if (organizeDelayMs > 0 && textOf(body).includes('整理成 JSON')) await new Promise((resolve) => setTimeout(resolve, organizeDelayMs));
    chat += 1;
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
