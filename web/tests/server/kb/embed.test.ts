import { describe, expect, it } from 'vitest';
import { MockEmbedder } from '@/server/kb/embed';

describe('MockEmbedder', () => {
  it('同文本同向量，1024 维且单位化，模型默认 xai:v1@1024', async () => {
    const m = new MockEmbedder();
    expect(m.model).toBe('xai:v1@1024');
    const [a] = await m.embed(['同一句'], 'embedding');
    const [b] = await m.embed(['同一句'], 'embedding');
    const [c] = await m.embed(['另一句'], 'embedding');
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    expect(a).toHaveLength(1024);
    const norm = Math.sqrt(a.reduce((s, x) => s + x * x, 0));
    expect(norm).toBeCloseTo(1, 5);
    expect(new MockEmbedder({ model: 'other' }).model).toBe('other');
  });

  it('fail 时抛错，模拟上游不可用', async () => {
    const m = new MockEmbedder({ fail: true });
    await expect(m.embed(['x'], 'embedding')).rejects.toThrow('embed unavailable');
    expect(m.calls).toBe(1);
  });
});
