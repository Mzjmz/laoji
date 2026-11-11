// 虚构样本 —— 用参考实现（/workspace/laoji/test-fixtures/redact-reference.mjs，纯函数、不出网）预跑 resume/ 样本，
// 并按 cases.jsonl 的 must_include / must_not_include 判分，与 expected_fail_on_reference 标记对照。
// 用法：node run-redact-ref.mjs [--print]
import fs from 'node:fs';
import {redact, residual} from '/workspace/laoji/test-fixtures/redact-reference.mjs';
import {stripMarker} from './strip-marker.mjs';
const dir = new URL('../resume/', import.meta.url).pathname;
const cases = fs.readFileSync(dir+'cases.jsonl','utf8').trim().split('\n').map(JSON.parse);
let unexpected = 0;
for (const c of cases) {
  const r = redact(stripMarker(fs.readFileSync(dir+c.input.file,'utf8')));
  const e = c.expected, out = r.text, status = residual(out) > 0 ? 'failed' : 'ok';
  const miss = (e.must_include||[]).filter(x => !out.includes(x));
  const leak = (e.must_not_include||[]).filter(x => out.includes(x));
  const pass = status === e.redact_status && (status === 'failed' || (!miss.length && !leak.length));
  const xfail = !!(c.expected_fail_on_reference && c.expected_fail_on_reference.value);
  const tag = pass ? (xfail ? 'XPASS(意外通过)' : 'PASS') : (xfail ? 'XFAIL(预期失败)' : 'FAIL');
  if (tag === 'FAIL' || tag.startsWith('XPASS')) unexpected++;
  console.log(c.id, tag, 'status='+status, miss.length ? 'MISS '+miss.join(' / ') : '', leak.length ? 'LEAK '+leak.join(' / ') : '');
  if (process.argv.includes('--print')) console.log(out);
}
console.log('unexpected =', unexpected); process.exit(unexpected ? 1 : 0);
