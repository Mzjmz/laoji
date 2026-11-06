import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { auditPiiPaths, auditSources, formatAuditTable } from '../../../scripts/audit-pii-paths';

const ROOT = path.resolve(__dirname, '../../..');

function lineOf(cite: string): string {
  const split = cite.lastIndexOf(':');
  const file = cite.slice(0, split);
  const line = Number(cite.slice(split + 1));
  return fs.readFileSync(path.join(ROOT, file), 'utf8').split(/\n/)[line - 1] ?? '';
}

describe('L4 脱敏路径只读审计', () => {
  const rows = auditPiiPaths(ROOT);

  it('问答、整理、PPT 的模型调用带文件:行号，且该行就是调用点', () => {
    const models = rows.filter((row) => row.through !== 'n/a');
    expect(models.map((row) => row.fn).sort()).toEqual([
      'createOrganizeBody',
      'generatePptOutline',
      'generatePptOutlineFromRepo',
      'sendMessage',
    ]);
    for (const row of models) {
      expect(row.modelCall).toMatch(/^web\/src\/.+\.ts:\d+$/);
      expect(lineOf(row.modelCall)).toMatch(/\.llm\.(chat|stream)\s*\(/);
      expect(row.redaction).not.toBe('—');
      for (const cite of row.redaction.split(', ')) {
        expect(cite).toMatch(/^web\/src\/.+\.ts:\d+$/);
        expect(lineOf(cite)).toContain('maskPiiPlaceholders');
      }
    }
    expect(models.find((row) => row.fn === 'sendMessage')?.through).toBe('partial');
    expect(models.find((row) => row.fn === 'createOrganizeBody')?.through).toBe('yes');
    expect(models.find((row) => row.fn === 'generatePptOutline')?.through).toBe('yes');
    expect(models.find((row) => row.fn === 'generatePptOutlineFromRepo')?.through).toBe('yes');
    const qa = models.find((row) => row.fn === 'sendMessage');
    expect(qa?.note).toContain('assistant');
    expect(qa?.note).toContain('conv.type');
  });

  it('PPT 渲染和 ppt_content 没有模型调用', () => {
    const idle = rows.filter((row) => row.through === 'n/a').map((row) => row.fn);
    expect(idle.sort()).toEqual(['generatePpt', 'generatePptFromRepo', 'ppt_content']);
  });

  it('审计表是只读文本，脚本源码不写文件', () => {
    const table = formatAuditTable(rows);
    expect(table).toContain('| 路径 | 函数 | 模型调用 | 脱敏调用 | 是否经过 | 说明 |');
    expect(table).toContain('maskPiiPlaceholders');
    expect(table).toMatch(/web\/src\/server\/kb\/services\/messages\.ts:\d+/);
    const src = fs.readFileSync(path.join(ROOT, 'scripts/audit-pii-paths.ts'), 'utf8');
    expect(src).not.toMatch(/writeFile|appendFile|unlink|rmSync|mkdirSync|truncate/);
  });

  it('材料正文不经过 maskPiiPlaceholders 时记为 no', () => {
    const found = auditSources([
      {
        rel: 'web/src/server/kb/services/organize.ts',
        text: `
          export async function createOrganizeBody() {
            const { text } = await sourceText(ctx, src, key);
            const req = { messages: [{ role: 'user', content: text }] };
            return ctx.llm.chat(req);
          }
        `,
      },
    ]);
    expect(found.find((row) => row.fn === 'createOrganizeBody')?.through).toBe('no');
  });

  it('材料正文包在 maskPiiPlaceholders 里时记为 yes', () => {
    const found = auditSources([
      {
        rel: 'web/src/server/kb/services/organize.ts',
        text: `
          export async function createOrganizeBody() {
            const { text } = await sourceText(ctx, src, key);
            const req = {
              messages: [{ role: 'user', content: maskPiiPlaceholders(text) }],
            };
            return ctx.llm.chat(req);
          }
        `,
      },
    ]);
    const row = found.find((item) => item.fn === 'createOrganizeBody');
    expect(row?.through).toBe('yes');
    expect(row?.redaction).toMatch(/:\d+$/);
  });
});
