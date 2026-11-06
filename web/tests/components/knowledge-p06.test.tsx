// @vitest-environment jsdom
/** FE-3 P06 + P04 操作：AC-04-1/2/3、AC-05-2/3/5、AC-06-1/2/3/4、quota.warn80、duplicates */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge, ORGANIZE_DAILY } from '@/mocks/fe-b-knowledge';
import * as k from '@/lib/knowledge/api';
import { renderWithProviders } from './render-with-providers';

let search = new URLSearchParams();
const push = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => search,
  usePathname: () => '/knowledge',
  useRouter: () => ({ push, replace: vi.fn() }),
}));
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryList } from '@/app/knowledge/_components/EntryList';

const quota = (remaining: number) =>
  http.get('*/api/v1/quota', () =>
    HttpResponse.json({
      date: '2026-10-23',
      items: [
        {
          key: 'organize_daily',
          used: ORGANIZE_DAILY - remaining,
          reserved: 0,
          limit: ORGANIZE_DAILY,
          remaining,
          warn80: false,
        },
      ],
    }),
  );
const renderP04 = () =>
  renderWithProviders(
    <KnowledgeShell>
      <EntryList />
    </KnowledgeShell>,
  );
const st = mockKnowledge.state;
const alive = () => st.entries.filter((e) => !e.deleted);

beforeEach(() => {
  server.use(...knowledgeHandlers, quota(ORGANIZE_DAILY));
  mockKnowledge.reset();
  search = new URLSearchParams();
  push.mockReset();
});
afterEach(() => cleanup());

const openDrawer = async () => {
  renderP04();
  fireEvent.click(await screen.findByTestId('open-drawer'));
  return screen.getByRole('dialog');
};
const paste = (text: string) =>
  fireEvent.change(screen.getByTestId('drawer-text'), { target: { value: text } });
const clickAct = async (id: string) => {
  await act(async () => {
    fireEvent.click(screen.getByTestId(id));
  });
};

describe('FE-3 P04 空间与分类操作', () => {
  it('AC-04-1 新建同名空间：提示 space.name_exists，「创建」置灰直到改名', async () => {
    renderP04();
    fireEvent.click(await screen.findByTestId('nav-create-space'));
    fireEvent.change(screen.getByTestId('space-name'), { target: { value: '数据开发' } });
    await clickAct('create-space-submit');
    expect((await screen.findByTestId('space-error')).dataset.copyKey).toBe('space.name_exists');
    expect((screen.getByTestId('create-space-submit') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId('space-name'), { target: { value: '数据仓库' } });
    await clickAct('create-space-submit');
    await waitFor(() => expect(st.spaces.map((s) => s.name)).toContain('数据仓库'));
    expect(st.spaces.at(-1)!.type).toBe('custom');
  });

  it('AC-04-3 已有 20 个空间：新建置灰并提示 space.limit；服务端 LIMIT_EXCEEDED(resource=space) 也提示', async () => {
    for (let i = 1; i < 20; i++) await k.createSpace({ name: `s${i}`, type: 'custom' });
    renderP04();
    await waitFor(() =>
      expect((screen.getByTestId('nav-create-space') as HTMLButtonElement).disabled).toBe(true),
    );
    expect(document.querySelector('[data-cell="S12"]')?.getAttribute('data-copy-key')).toBe(
      'space.limit',
    );
    cleanup();
    st.spaces.splice(1);
    server.use(
      http.post('*/api/v1/spaces', () =>
        HttpResponse.json(
          { code: 'LIMIT_EXCEEDED', message: 'x', details: { resource: 'space', limit: 20 } },
          { status: 409 },
        ),
      ),
    );
    renderP04();
    fireEvent.click(await screen.findByTestId('nav-create-space'));
    fireEvent.change(screen.getByTestId('space-name'), { target: { value: 'x' } });
    await clickAct('create-space-submit');
    expect((await screen.findByTestId('space-error')).dataset.copyKey).toBe('space.limit');
  });

  it('S4 无空间时「新建空间」可用', async () => {
    st.spaces.splice(0);
    renderP04();
    fireEvent.click(await screen.findByTestId('create-space'));
    expect(screen.getByTestId('space-name')).toBeTruthy();
  });

  it('分类新建、重命名、重名提示', async () => {
    renderP04();
    fireEvent.click(await screen.findByTestId('new-category'));
    fireEvent.change(screen.getByTestId('new-category-name'), { target: { value: '数据建模' } });
    await clickAct('new-category-submit');
    const name = screen.getByTestId('new-category-name');
    const alert = await screen.findByText('分类名已存在，换一个吧');
    expect(alert.getAttribute('data-copy-key')).toBe('category.name_exists');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(name.closest('form')?.contains(alert)).toBe(true);
    expect(name.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.change(screen.getByTestId('new-category-name'), { target: { value: '调度' } });
    await clickAct('new-category-submit');
    await waitFor(() => expect(screen.getAllByTestId('category-item')).toHaveLength(3));
    fireEvent.click(screen.getByLabelText('重命名 调度'));
    fireEvent.change(screen.getByTestId('rename-category-name'), { target: { value: '任务调度' } });
    await clickAct('rename-category-submit');
    await waitFor(() => expect(st.categories.map((c) => c.name)).toContain('任务调度'));
  });

  it('AC-04-2 删除有条目的分类：弹窗显示 entry_count，必须选移到其他分类或一起删除', async () => {
    renderP04();
    await screen.findAllByTestId('category-item');
    fireEvent.click(screen.getByLabelText('删除 数据建模'));
    expect(screen.getByRole('dialog').textContent).toContain('确定删除分类「数据建模」？');
    await act(async () => {
      fireEvent.click(screen.getByTestId('delete-category-ask'));
    });
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).getByTestId('delete-category-count').textContent).toBe(
      '分类下有 1 条，请选择处理方式',
    );
    expect((within(dlg).getByTestId('delete-category-confirm') as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(within(dlg).getByTestId('mode-move'));
    await act(async () => {
      fireEvent.click(within(dlg).getByTestId('delete-category-confirm'));
    });
    await waitFor(() => expect(st.categories.map((c) => c.name)).toEqual(['OLAP（ClickHouse）']));
    expect(alive()[0]!.category_id).toBe(st.categories[0]!.id);
  });

  it('AC-04-2 删除空分类也要二次确认：关闭不删，确认后删除且不弹 mode 选择', async () => {
    renderP04();
    await screen.findAllByTestId('category-item');
    fireEvent.click(screen.getByLabelText('删除 OLAP（ClickHouse）'));
    expect(screen.getByRole('dialog').textContent).toContain(
      '确定删除分类「OLAP（ClickHouse）」？',
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(st.categories).toHaveLength(2);
    fireEvent.click(screen.getByLabelText('删除 OLAP（ClickHouse）'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('delete-category-ask'));
    });
    await waitFor(() => expect(st.categories).toHaveLength(1));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('FE-3 P06 录入抽屉', () => {
  it('新建条目 409 LIMIT_EXCEEDED resource=entry 弹 toast、无小己元素', async () => {
    server.use(
      http.post('*/api/v1/entries', () =>
        HttpResponse.json(
          { code: 'LIMIT_EXCEEDED', message: 'full', details: { resource: 'entry', limit: 3 } },
          { status: 409 },
        ),
      ),
    );
    await openDrawer();
    const mascots = () =>
      document.querySelectorAll('[data-pose], img[alt="小己"], img[data-role="mini"]').length;
    const before = mascots();
    paste('满了也要能提示\n正文');
    await clickAct('direct-save');
    const toast = await screen.findByRole('status');
    expect(toast.getAttribute('data-copy-key')).toBe('entry.limit');
    expect(toast.textContent).toBe('这个空间的条目满了，删掉一些再添加吧');
    expect(toast.querySelector('img, [data-pose], [data-role]')).toBeNull();
    expect(document.querySelectorAll('[data-copy-key="entry.limit"]')).toHaveLength(1);
    expect(
      screen.getByRole('dialog').querySelector('[data-pose], img[alt="小己"], [data-role="mini"]'),
    ).toBeNull();
    expect(document.querySelectorAll('[data-pose]')).toHaveLength(0);
    expect(mascots()).toBe(before);
    expect((screen.getByTestId('direct-save') as HTMLButtonElement).disabled).toBe(false);
    expect(alive()).toHaveLength(1);
  });

  it('S5「录入第一条」打开抽屉；直接保存入库', async () => {
    const [sp] = await k.listSpaces();
    const cats = await k.listCategories(sp!.id!);
    search = new URLSearchParams({ space: sp!.id!, cat: cats[1]!.id! });
    renderP04();
    fireEvent.click(await screen.findByTestId('first-entry'));
    paste('第一行当标题\n正文');
    await clickAct('direct-save');
    await waitFor(() => expect(alive()).toHaveLength(2));
    expect(alive()[1]).toMatchObject({
      title: '第一行当标题',
      category_id: cats[1]!.id,
      status: 'active',
    });
  });

  it('AC-05-5 选 .docx：提示 upload.bad_type', async () => {
    await openDrawer();
    fireEvent.click(screen.getByTestId('tab-file'));
    fireEvent.change(screen.getByTestId('upload-input'), {
      target: { files: [new File(['x'], 'a.docx')] },
    });
    expect(document.querySelector('[data-copy-key="upload.bad_type"]')?.textContent).toBe(
      '不支持 .docx 格式',
    );
  });

  it('AC-05-2 上传 12MB PDF：提示 upload.too_large，不发请求', async () => {
    let posted = 0;
    server.events.on('request:start', ({ request }) => {
      if (request.url.endsWith('/files')) posted += 1;
    });
    await openDrawer();
    fireEvent.click(screen.getByTestId('tab-file'));
    const f = new File(['x'], 'big.pdf');
    Object.defineProperty(f, 'size', { value: 12 * 1024 * 1024 });
    fireEvent.change(screen.getByTestId('upload-input'), { target: { files: [f] } });
    expect(document.querySelector('[data-copy-key="upload.too_large"]')).not.toBeNull();
    expect(posted).toBe(0);
    server.events.removeAllListeners();
  });

  it('AC-05-3 扫描件 PDF：服务端 422 SCANNED_PDF → upload.scanned_pdf', async () => {
    server.use(
      http.post('*/api/v1/files', () =>
        HttpResponse.json({ code: 'SCANNED_PDF', message: 'x' }, { status: 422 }),
      ),
    );
    await openDrawer();
    fireEvent.click(screen.getByTestId('tab-file'));
    await act(async () => {
      fireEvent.change(screen.getByTestId('upload-input'), {
        target: { files: [new File(['x'], 'scan.pdf')] },
      });
    });
    await waitFor(() =>
      expect(document.querySelector('[data-copy-key="upload.scanned_pdf"]')).not.toBeNull(),
    );
  });

  it('AC-06-4 整理次数用完：「提交 AI 整理」置灰（S36），「直接保存」仍可用', async () => {
    server.use(quota(0));
    await openDrawer();
    paste('一些笔记');
    await waitFor(() =>
      expect((screen.getByTestId('organize') as HTMLButtonElement).disabled).toBe(true),
    );
    expect(screen.getByTestId('organize').dataset.cell).toBe('S36');
    expect((screen.getByTestId('direct-save') as HTMLButtonElement).disabled).toBe(false);
  });

  it('AC-06-3 整理超时：提示 organize.timeout，原文保留可重试，不扣次', async () => {
    await openDrawer();
    paste('[mock:timeout] 原文');
    await clickAct('organize');
    await waitFor(() =>
      expect(document.querySelector('[data-copy-key="organize.timeout"]')).not.toBeNull(),
    );
    expect((screen.getByTestId('drawer-text') as HTMLTextAreaElement).value).toBe(
      '[mock:timeout] 原文',
    );
    expect((screen.getByTestId('organize') as HTMLButtonElement).disabled).toBe(false);
    expect(st.organizeUsed).toBe(0);
  });
});

describe('FE-3 P06 AI 对比', () => {
  const organizeText = async (text: string) => {
    await openDrawer();
    paste(text);
    await clickAct('organize');
    return screen.findAllByTestId('organize-item');
  };

  it('AC-06-1 返回对比结果，未确认前不入库；duplicates 显示疑似重复', async () => {
    const items = await organizeText('星型模型\n说明\n\n另一段');
    expect(items).toHaveLength(2);
    expect(screen.getByTestId('original').textContent).toContain('另一段');
    expect(within(items[0]!).getByTestId('duplicate-hint').textContent).toBe(
      '可能与已有条目重复：《星型模型和雪花模型的区别》',
    );
    expect(within(items[1]!).queryByTestId('duplicate-hint')).toBeNull();
    expect(alive()).toHaveLength(1);
  });

  it('AC-06-2 拆成 3 条只勾 2 条确认：只入库 2 条，计 1 次', async () => {
    const categoryId = st.categories[0]!.id!;
    search = new URLSearchParams({ cat: categoryId });
    await openDrawer();
    await waitFor(() =>
      expect((screen.getByTestId('drawer-category') as HTMLSelectElement).value).toBe(categoryId),
    );
    paste('甲\n\n乙\n\n丙');
    await clickAct('organize');
    const items = await screen.findAllByTestId('organize-item');
    expect(items).toHaveLength(3);
    fireEvent.click(within(items[1]!).getByRole('checkbox'));
    expect(screen.getByTestId('picked').textContent).toBe('已选 2/3');
    await clickAct('confirm-organize');
    await waitFor(() => expect(alive()).toHaveLength(3));
    expect(
      alive()
        .slice(1)
        .map((e) => e.title),
    ).toEqual(['甲', '丙']);
    expect(st.organizeUsed).toBe(1);
    expect(screen.queryByTestId('organize-items')).toBeNull();
  });

  it('首次达到 80% 时提示一次 quota.warn80', async () => {
    st.organizeUsed = ORGANIZE_DAILY * 0.8 - 1;
    await organizeText('一段');
    const toast = await screen.findByText(/今天的AI 整理还剩 6 次/);
    expect(toast.getAttribute('data-copy-key')).toBe('quota.warn80');
  });

  it('返回编辑原文：回到抽屉并带回原文', async () => {
    await organizeText('原文内容');
    fireEvent.click(screen.getByText('返回编辑原文'));
    expect((screen.getByTestId('drawer-text') as HTMLTextAreaElement).value).toBe('原文内容');
  });
});
