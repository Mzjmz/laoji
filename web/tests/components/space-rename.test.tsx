// @vitest-environment jsdom
/** P04 空间改名：成功、重名 space.name_exists、1–20 个码点、读书空间也可改。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { t } from '@/lib/i18n';
import type { Space } from '@/lib/knowledge/api';
import { renderWithProviders } from './render-with-providers';

let search = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useSearchParams: () => search,
  usePathname: () => '/knowledge',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryList } from '@/app/knowledge/_components/EntryList';

const st = mockKnowledge.state;
const renderP04 = () =>
  renderWithProviders(
    <KnowledgeShell>
      <EntryList />
    </KnowledgeShell>,
  );

function watchSpacePatch() {
  const bodies: unknown[] = [];
  const onStart = async ({ request }: { request: Request }) => {
    if (request.method === 'PATCH' && /\/api\/v1\/spaces\/[^/]+$/.test(request.url))
      bodies.push(await request.clone().json());
  };
  server.events.on('request:start', onStart);
  return {
    bodies,
    stop() {
      server.events.removeListener('request:start', onStart);
    },
  };
}

async function openRename(label: string) {
  fireEvent.click(await screen.findByRole('button', { name: `重命名 ${label}` }));
  const dialog = screen.getByRole('dialog', { name: '重命名' });
  return {
    dialog,
    input: screen.getByRole('textbox', { name: '空间名' }) as HTMLInputElement,
    save: () => screen.getByRole('button', { name: '保存' }) as HTMLButtonElement,
  };
}

beforeEach(() => {
  server.use(...knowledgeHandlers);
  mockKnowledge.reset();
  search = new URLSearchParams();
});
afterEach(() => {
  server.events.removeAllListeners();
  cleanup();
});

describe('P04 空间改名', () => {
  it('改名成功：列表和标题换成新名字，请求体只有 trim 后的 name', async () => {
    const watch = watchSpacePatch();
    renderP04();
    const trigger = await screen.findByRole('button', { name: '重命名 数据开发' });
    expect(trigger.textContent).toBe('重命名');
    const { input, save } = await openRename('数据开发');
    expect(input.value).toBe('数据开发');
    expect(save().disabled).toBe(true);
    fireEvent.change(input, { target: { value: '  数仓练习  ' } });
    expect(save().disabled).toBe(false);
    await act(async () => {
      fireEvent.click(save());
    });
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('数仓练习'),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('space-item').textContent).toContain('数仓练习');
    expect(screen.getByTestId('space-item').textContent).not.toContain('数据开发');
    expect(st.spaces.map((s) => s.name)).toEqual(['数仓练习']);
    expect(watch.bodies).toEqual([{ name: '数仓练习' }]);
    watch.stop();
  });

  it('重名提示 space.name_exists，确认置灰，改开后才能再保存', async () => {
    st.spaces.push({
      id: '00000000-0000-4000-8000-0000000000bb',
      name: '数仓练习',
      type: 'custom',
      role_key: null,
      description: null,
      icon: null,
      is_system: false,
      entry_count: 0,
      updated_at: new Date().toISOString(),
    });
    renderP04();
    const { input, save } = await openRename('数据开发');
    fireEvent.change(input, { target: { value: '数仓练习' } });
    await act(async () => {
      fireEvent.click(save());
    });
    const alert = await screen.findByTestId('rename-space-error');
    expect(alert.getAttribute('data-copy-key')).toBe('space.name_exists');
    expect(alert.textContent).toBe(t('space.name_exists'));
    expect(input.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(save().disabled).toBe(true);
    expect(st.spaces[0]!.name).toBe('数据开发');
    fireEvent.change(input, { target: { value: '数仓练习室' } });
    expect(screen.queryByTestId('rename-space-error')).toBeNull();
    expect(save().disabled).toBe(false);
    await act(async () => {
      fireEvent.click(save());
    });
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('数仓练习室'),
    );
  });

  it('空与空白不能保存，1 与 20 个码点可以，21 个码点提示 common.too_long 且不发请求', async () => {
    const watch = watchSpacePatch();
    renderP04();
    const { input, save } = await openRename('数据开发');

    fireEvent.change(input, { target: { value: '' } });
    expect(save().disabled).toBe(true);
    fireEvent.change(input, { target: { value: '   ' } });
    expect(save().disabled).toBe(true);

    fireEvent.change(input, { target: { value: '库' } });
    expect([...input.value].length).toBe(1);
    expect(save().disabled).toBe(false);
    await act(async () => {
      fireEvent.click(save());
    });
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('库'));

    const twenty = '😀'.repeat(20);
    expect([...twenty].length).toBe(20);
    expect(twenty.length).toBe(40);
    const again = await openRename('库');
    fireEvent.change(again.input, { target: { value: twenty } });
    expect(again.save().disabled).toBe(false);
    await act(async () => {
      fireEvent.click(again.save());
    });
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(twenty));

    const cjk = '中'.repeat(20);
    const third = await openRename(twenty);
    fireEvent.change(third.input, { target: { value: cjk } });
    await act(async () => {
      fireEvent.click(third.save());
    });
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(cjk));

    const over = `${cjk}中`;
    const overEmoji = `${'😀'.repeat(20)}中`;
    expect([...over].length).toBe(21);
    expect([...overEmoji].length).toBe(21);
    const blocked = await openRename(cjk);
    for (const value of [over, overEmoji]) {
      fireEvent.change(blocked.input, { target: { value } });
      const alert = screen.getByTestId('rename-space-error');
      expect(alert.getAttribute('data-copy-key')).toBe('common.too_long');
      expect(
        blocked.input.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(blocked.save().disabled).toBe(true);
      await act(async () => {
        fireEvent.click(blocked.save());
      });
    }
    expect(st.spaces[0]!.name).toBe(cjk);
    expect(watch.bodies).toEqual([{ name: '库' }, { name: twenty }, { name: cjk }]);
    watch.stop();
  });

  it('F03 读书空间可以改名，仍然没有删除入口', async () => {
    const watch = watchSpacePatch();
    const sys: Space = {
      id: '00000000-0000-4000-8000-0000000000aa',
      name: '读书',
      type: 'reading',
      role_key: null,
      description: null,
      icon: null,
      is_system: true,
      entry_count: 0,
      updated_at: new Date().toISOString(),
    };
    st.spaces.push(sys);
    search = new URLSearchParams({ space: sys.id! });
    renderP04();
    await screen.findByRole('button', { name: '重命名 读书' });
    expect(screen.queryByTestId('delete-space')).toBeNull();
    const { input, save } = await openRename('读书');
    fireEvent.change(input, { target: { value: '夜读' } });
    await act(async () => {
      fireEvent.click(save());
    });
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('夜读'));
    expect(st.spaces.find((s) => s.id === sys.id)?.name).toBe('夜读');
    expect(st.spaces.find((s) => s.name === '数据开发')).toBeTruthy();
    expect(watch.bodies).toEqual([{ name: '夜读' }]);
    watch.stop();
  });
});
