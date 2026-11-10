// PR-2 M3 用的假 Grok Build：不调模型，只在作业目录写 RESULT.json 后退出 0。
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
if (!dir) process.exit(2);
writeFileSync(path.join(dir, 'RESULT.json'), JSON.stringify({ content: 'm3-mock-answer' }));
