// @vitest-environment jsdom
/** FX89-05：直接保存 / 编辑保存失败留在原地，正文还在，能看见原因，且没有未处理拒绝。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { ApiError } from '@/lib/errors';
import { COPY } from '@/lib/generated/error-map';
import * as k from '@/lib/knowledge/api';
import { renderWithProviders } from './render-with-providers';

let search = new URLSearchParams();
const push = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => search,
  usePathname: () => '/knowledge',
  useRouter: () => ({ push, replace: vi.fn() }),
}));
import { EntryList } from '@/app/knowledge/_components/EntryList';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryEditor } from '@/app/knowledge/entries/_components/EntryEditor';

const ME = { id: 'u1', email: 'a@b.com', onboarded: true, target_roles: ['data_dev'] };
const BODY = '网络失败也要留住\n正文还在';
const TITLE = '留住的标题';
const rejections: unknown[] = [];
const onRejection = (reason: unknown) => {
  rejections.push(reason);
};

let entryId = '';
const entry = () => mockKnowledge.state.entries.find((e) => e.id === entryId)!;
const alive = () => mockKnowledge.state.entries.filter((e) => !e.deleted);

beforeEach(() => {
  rejections.length = 0;
  process.on('unhandledRejection', onRejection);
  server.use(
    ...knowledgeHandlers,
    http.get('*/api/v1/me', () => HttpResponse.json(ME)),
  );
  mockKnowledge.reset();
  localStorage.clear();
  search = new URLSearchParams();
  push.mockReset();
  entryId = mockKnowledge.state.entries[0]!.id!;
});
afterEach(() => {
  process.off('unhandledRejection', onRejection);
  cleanup();
});

const renderList = () =>
  renderWithProviders(
    <KnowledgeShell>
      <EntryList />
    </KnowledgeShell>,
  );

const clickAct = async (id: string) => {
  await act(async () => {
    fireEvent.click(screen.getByTestId(id));
  });
};

async function openAndType() {
  renderList();
  fireEvent.click(await screen.findByTestId('open-drawer'));
  fireEvent.change(await screen.findByTestId('drawer-title'), { target: { value: TITLE } });
  fireEvent.change(screen.getByTestId('drawer-text'), { target: { value: BODY } });
  await waitFor(() =>
    expect((screen.getByTestId('direct-save') as HTMLButtonElement).disabled).toBe(false),
  );
}

async function expectDrawerKept() {
  const dialog = screen.getByRole('dialog');
  expect((within(dialog).getByTestId('drawer-title') as HTMLInputElement).value).toBe(TITLE);
  expect((within(dialog).getByTestId('drawer-text') as HTMLTextAreaElement).value).toBe(BODY);
  const alert = within(dialog).getByTestId('direct-save-error');
  expect(alert.getAttribute('role')).toBe('alert');
  expect(alert.getAttribute('data-copy-key')).toBe('common.error');
  expect(alert.textContent).toBe(COPY['common.error']);
  expect((within(dialog).getByTestId('direct-save') as HTMLButtonElement).disabled).toBe(false);
  expect(alive()).toHaveLength(1);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(rejections).toEqual([]);
}

describe('直接保存失败留在抽屉', () => {
  it('createEntry 拒绝 500 ApiError：抽屉不关、正文还在、看见原因、没有未处理拒绝', async () => {
    server.use(
      http.post('*/api/v1/entries', () =>
        HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'boom' }, { status: 500 }),
      ),
    );
    const rejected = await k.createEntry({ title: 'probe' }).then(
      () => {
        throw new Error('createEntry should reject');
      },
      (reason: unknown) => reason,
    );
    expect(rejected).toBeInstanceOf(ApiError);
    expect(rejected).toMatchObject({ status: 500, code: 'INTERNAL_ERROR' });
    await openAndType();
    await clickAct('direct-save');
    await screen.findByTestId('direct-save-error');
    await expectDrawerKept();
  });

  it('createEntry 拒绝 TypeError：同样留在抽屉，再点一次可以保存', async () => {
    server.use(http.post('*/api/v1/entries', () => HttpResponse.error()));
    await expect(k.createEntry({ title: 'probe' })).rejects.toBeInstanceOf(TypeError);
    await openAndType();
    await clickAct('direct-save');
    await screen.findByTestId('direct-save-error');
    await expectDrawerKept();
    server.use(...knowledgeHandlers);
    await clickAct('direct-save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText('已保存')).toBeTruthy();
    const saved = alive().find((row) => row.title === TITLE);
    expect(saved?.content_md).toBe(BODY);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(rejections).toEqual([]);
  });
});

describe('编辑保存失败留在编辑页', () => {
  it('updateEntry 抛 TypeError：common.error 可见，标题和正文还在', async () => {
    server.use(http.patch('*/api/v1/entries/:entryId', () => HttpResponse.error()));
    await expect(k.updateEntry(entryId, 1, { title: 'probe' })).rejects.toBeInstanceOf(TypeError);
    renderWithProviders(<EntryEditor entryId={entryId} />);
    const title = (await screen.findByTestId('title')) as HTMLInputElement;
    fireEvent.change(title, { target: { value: '还在的标题' } });
    fireEvent.change(screen.getByTestId('content'), { target: { value: '还在的正文' } });
    expect(document.querySelector('[data-copy-key="common.error"]')).toBeNull();
    await clickAct('save');
    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-copy-key')).toBe('common.error');
    expect(alert.textContent).toBe(COPY['common.error']);
    expect((screen.getByTestId('title') as HTMLInputElement).value).toBe('还在的标题');
    expect((screen.getByTestId('content') as HTMLTextAreaElement).value).toBe('还在的正文');
    expect((screen.getByTestId('save') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId('save').textContent).toBe('保存');
    expect(screen.queryByTestId('version-conflict')).toBeNull();
    expect(push).not.toHaveBeenCalled();
    expect(entry().title).toBe('星型模型和雪花模型的区别');
    expect(entry().version).toBe(1);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(rejections).toEqual([]);
  });
});
