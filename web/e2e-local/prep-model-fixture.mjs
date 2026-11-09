/** T81-03 本机模型上游。合成结果，只验证接线。不打外网，不记录提示词。 */
import http from 'node:http';

const PORT = Number(process.env.PREP_FIXTURE_PORT);
const LABEL = '合成结果，只验证接线';
const QUOTE = '建设离线数仓 4 层模型（ODS/DWD/DWS/ADS）';
const scenes = [];
let remote = 0;
const SKILLS =
  '[{"name":"Hive","kind":"hard","weight":40},{"name":"Spark","kind":"hard","weight":30},{"name":"沟通","kind":"soft","weight":30}]';
const PATHS =
  '[{"track":"tech_expert","desc":"深耕计算引擎"},{"track":"biz_expert","desc":"对齐指标口径"},{"track":"general","desc":"数据质量可迁移"}]';
// prettier-ignore
const QUESTION_CATS = ['self_awareness', 'project', 'technical', 'behavioral', 'learning', 'pressure'];
/** 开关。下一次 job_match 回一次不可重试的 400，步骤 2 失败；之后的 job_match 成功。 */
let failStep2Once = false;

function local(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}
// prettier-ignore
function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}
function requiredOf(body) {
  const list = body?.response_format?.json_schema?.schema?.required;
  return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
}
function userText(body) {
  const list = Array.isArray(body?.messages) ? body.messages : [];
  return list.map((m) => (typeof m?.content === 'string' ? m.content : '')).join('\n');
}
// prettier-ignore
function headerOn(req) { const value = req.headers['x-prep-fail-step2']; return value === '1' || value === 'once'; }
/** 六类各 2 题，共 12。basis=jd，字段对齐 job_questions。合成结果，只验证接线。 */
// prettier-ignore
function questions() {
  const out = [];
  for (const category of QUESTION_CATS) for (let n = 1; n <= 2; n += 1) out.push({ category, stem: `${LABEL}：${category} 第 ${n} 题`, skill: 'Hive', basis: 'jd', entry_ids: [], quote: '负责 ODS 到 ADS 的模型设计', points: [`${LABEL}的回答要点`] });
  return { questions: out };
}
// prettier-ignore
function payload(name, need, text) {
  if (name === 'job_analyze') {
    const out = { summary: `${LABEL}。这个岗位要做离线数仓和指标口径。`, skills: JSON.parse(SKILLS), career_paths: JSON.parse(PATHS) };
    if (need.includes('truth')) out.truth = { strengths: [`${LABEL}的优势`], challenges: ['口径容易漂移'], advice: '先对齐指标再谈实现' };
    return out;
  }
  if (name === 'job_plan') {
    const out = { checklist: [{ text: `${LABEL}：补一条指标口径笔记` }] };
    if (need.includes('strategy')) out.strategy = [{ title: '补口径笔记', why: LABEL, action: '去补笔记', follow_up: '口径由谁确认' }];
    return out;
  }
  if (name === 'job_questions') return questions();
  if (name !== 'job_match') return null;
  const id = /<resume id="([^"]+)"/.exec(text)?.[1];
  const evidence = id && text.includes(QUOTE) ? [{ type: 'resume', ref_id: id, quote: QUOTE }] : [];
  return { skills: [{ name: 'Hive', level: 'mastered', evidence }, { name: 'Spark', level: 'partial', evidence: [] }, { name: '沟通', level: 'gap', evidence: [] }] };
}
if (!Number.isInteger(PORT) || PORT <= 0) {
  process.stderr.write('prep-model-fixture: missing port\n');
  process.exit(1);
}
// prettier-ignore
http.createServer((req, res) => {
  if (!local(req.socket.remoteAddress || '')) { remote += 1; send(res, 403, { remote: true }); return; }
  if (req.method === 'GET' && req.url === '/health') { send(res, 200, { label: LABEL, chats: scenes.length, scenes, remote, fail_step2_once: failStep2Once }); return; }
  if (req.method === 'POST' && req.url === '/switch') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body = {};
      const text = Buffer.concat(chunks).toString('utf8');
      if (text) {
        try { body = JSON.parse(text); } catch { send(res, 400, { error: 'bad_json' }); return; }
      }
      if (!headerOn(req) && body.fail_step2_once !== true) { send(res, 400, { error: 'switch' }); return; }
      failStep2Once = true;
      send(res, 200, { fail_step2_once: true });
    });
    return;
  }
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { send(res, 404, { error: 'not_found' }); return; }
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { send(res, 400, { error: 'bad_json' }); return; }
    const schema = body?.response_format?.json_schema?.name;
    if (schema === 'job_match' && (headerOn(req) || failStep2Once)) {
      failStep2Once = false;
      send(res, 400, { error: 'step2_once' });
      return;
    }
    const content = payload(schema, requiredOf(body), userText(body));
    if (!content) { send(res, 400, { error: 'unknown_schema' }); return; }
    scenes.push(schema);
    send(res, 200, { choices: [{ message: { content: JSON.stringify(content) } }], usage: { prompt_tokens: 0, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 0 } } });
  });
}).listen(PORT, '127.0.0.1');
