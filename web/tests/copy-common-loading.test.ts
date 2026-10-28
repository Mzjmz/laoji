/** Q13-09：附录 F common.loading。末尾是一个 U+2026，不是三个点。 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { COPY } from '@/lib/generated/error-map';

const APPENDIX_F = '\u6b63\u5728\u52a0\u8f7d\u2026';

describe('Q13-09 common.loading', () => {
  it('appendix F common.loading / AC-G-13：common.loading 等于附录 F', () => {
    const spec = path.resolve(__dirname, '../../docs/spec/error-codes.json');
    const copy = JSON.parse(fs.readFileSync(spec, 'utf8')).copy['common.loading'];
    expect(copy).toBe(APPENDIX_F);
    expect(COPY['common.loading']).toBe('\u6b63\u5728\u52a0\u8f7d\u2026');
  });
});
