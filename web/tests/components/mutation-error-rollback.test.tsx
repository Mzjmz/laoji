// @vitest-environment jsdom
/** T88-02：会话与备战清单变更失败要出红字、回滚乐观状态，且没有未处理拒绝。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { ChatThread } from '@/app/chat/_components/ChatThread';
import { ConvList } from '@/app/chat/_components/ConvList';
import { CardStage } from '@/components/prep/CardStage';
import { createConversation, updateConversation, type Scope } from '@/lib/chat/api';
import { getJobCard } from '@/lib/api/prep';
import { t } from '@/lib/i18n';
import { mockChat } from '@/mocks/fe-b-chat';
import { mockKnowledge } from '@/mocks/fe-b-knowledge';
import { server } from '@/mocks/node';
import { mockPrep } from '@/mocks/prep/control';
import { PREP_SPACE_ID } from '@/mocks/prep/ids';
import { nav } from '../chat-nav';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', async () => {
  const m = await import('../chat-nav');
  return {
    useSearchParams: () => m.useNavSearch(),
    usePathname: () => m.nav.pathname,
    useRouter: () => ({ push: m.nav.push, replace: m.nav.replace, prefetch: () => undefined }),
  };
});

const SPACE_B = '00000000-0000-4000-8000-0000000000b2';
const ITEM = '00000000-0000-4000-8000-0000000000c9';
const rejections: unknown[] = [];
const onRejection = (reason: unknown) => {
  rejections.push(reason);
};

type Kind = '500' | 'network';

function fail(method: 'post' | 'patch' | 'delete', path: string, kind: Kind) {
  server.use(
    http[method](path, () =>
      kind === 'network'
        ? HttpResponse.error()
        : HttpResponse.json(
            { code: 'INTERNAL_ERROR', message: 'boom', details: {} },
            { status: 500 },
          ),
    ),
  );
}

async function expectCommonError(root: HTMLElement = document.body) {
  const alert = await within(root).findByRole('alert');
  expect(alert.getAttribute('data-copy-key')).toBe('common.error');
  expect(alert.textContent).toBe(t('common.error'));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(rejections).toHaveLength(0);
}

function addSpace() {
  const base = mockKnowledge.state.spaces[0];
  if (!base) throw new Error('missing space');
  mockKnowledge.state.spaces.push({ ...base, id: SPACE_B, name: '另一空间' });
}

async function openMenu(title: string, action: '重命名' | '删除') {
  const row = (await screen.findByRole('button', { name: title })).closest('li') as HTMLElement;
  fireEvent.click(within(row).getByRole('button', { name: '会话菜单' }));
  fireEvent.click(within(row).getByRole('button', { name: action }));
}

beforeEach(() => {
  rejections.length = 0;
  process.on('unhandledRejection', onRejection);
  nav.pathname = '/chat';
  nav.reset();
  nav.push.mockClear();
  nav.replace.mockClear();
});

afterEach(() => {
  process.off('unhandledRejection', onRejection);
  cleanup();
});

describe.each(['500', 'network'] as const)('T88-02 变更失败 %s', (kind) => {
  it('ChatThread 切换引用知识库失败后勾选回到详情', async () => {
    const created = await createConversation({ type: 'chat', use_kb: false });
    fail('patch', '*/api/v1/conversations/:conversationId', kind);
    nav.reset(`c=${created.id}`);
    renderWithProviders(<ChatThread />);
    const box = (await screen.findByRole('checkbox', { name: '引用知识库' })) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await expectCommonError();
    expect((screen.getByRole('checkbox', { name: '引用知识库' }) as HTMLInputElement).checked).toBe(
      false,
    );
    expect(mockChat.state.convs.find((row) => row.id === created.id)?.use_kb).toBe(false);
  });

  it('ChatThread 改范围失败后回到详情里的空间', async () => {
    addSpace();
    const created = await createConversation({
      type: 'chat',
      use_kb: true,
      space_scope: { mode: 'space', space_id: PREP_SPACE_ID } as Scope,
    });
    fail('patch', '*/api/v1/conversations/:conversationId', kind);
    nav.reset(`c=${created.id}`);
    renderWithProviders(<ChatThread />);
    const select = (await screen.findByRole('combobox', { name: '范围' })) as HTMLSelectElement;
    await screen.findByRole('option', { name: '另一空间' });
    expect(select.value).toBe(PREP_SPACE_ID);
    fireEvent.change(select, { target: { value: SPACE_B } });
    await expectCommonError();
    expect((screen.getByRole('combobox', { name: '范围' }) as HTMLSelectElement).value).toBe(
      PREP_SPACE_ID,
    );
    expect(mockChat.state.convs.find((row) => row.id === created.id)?.space_scope).toMatchObject({
      space_id: PREP_SPACE_ID,
    });
  });

  it('ChatThread 首句创建会话失败时留在输入框', async () => {
    fail('post', '*/api/v1/conversations', kind);
    renderWithProviders(<ChatThread />);
    await screen.findByText('想聊点什么？');
    fireEvent.change(screen.getByTestId('composer'), { target: { value: '第一句' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await expectCommonError();
    expect((screen.getByTestId('composer') as HTMLTextAreaElement).value).toBe('第一句');
    expect(mockChat.state.convs).toHaveLength(0);
    expect(nav.replace).not.toHaveBeenCalled();
    expect(screen.getByText('想聊点什么？')).toBeTruthy();
  });

  it('ChatThread 空态新建对话失败时仍是空态', async () => {
    fail('post', '*/api/v1/conversations', kind);
    renderWithProviders(<ChatThread />);
    await screen.findByText('想聊点什么？');
    fireEvent.click(screen.getByRole('button', { name: '新建对话' }));
    await expectCommonError();
    expect(screen.getByText('想聊点什么？')).toBeTruthy();
    expect(mockChat.state.convs).toHaveLength(0);
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it('ConvList 删除失败时会话还在，对话框留下错误', async () => {
    const created = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(created.id!, { title: '要删的会话' });
    fail('delete', '*/api/v1/conversations/:conversationId', kind);
    renderWithProviders(
      <ConvList type="chat" createLabel="+ 新建对话" onCreate={() => undefined} />,
    );
    await openMenu('要删的会话', '删除');
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '删除' }));
    await expectCommonError(dialog);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('button', { name: '要删的会话' })).toBeTruthy();
    expect(mockChat.state.convs.find((row) => row.id === created.id)?.deleted).not.toBe(true);
  });

  it('ConvList 重命名遇到非校验错误时不关对话框，原标题还在', async () => {
    const created = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(created.id!, { title: '原标题' });
    fail('patch', '*/api/v1/conversations/:conversationId', kind);
    renderWithProviders(
      <ConvList type="chat" createLabel="+ 新建对话" onCreate={() => undefined} />,
    );
    await openMenu('原标题', '重命名');
    fireEvent.change(screen.getByRole('textbox', { name: '会话标题' }), {
      target: { value: '改不到' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await expectCommonError(screen.getByRole('dialog'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('button', { name: '原标题' })).toBeTruthy();
    expect(mockChat.state.convs.find((row) => row.id === created.id)?.title).toBe('原标题');
  });

  it('CardStage 勾选清单失败时勾选回到卡片数据', async () => {
    const card = mockPrep.seed({
      plan: {
        checklist: [{ id: ITEM, text: '补一条笔记', done: false, target_category_id: null }],
      },
    });
    fail('patch', '*/api/v1/job-cards/:jobCardId/checklist', kind);
    renderWithProviders(<CardStage id={card.id!} view="match" pollMs={60_000} />);
    const box = (await screen.findByTestId(`check-${ITEM}`)) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await expectCommonError();
    expect((screen.getByTestId(`check-${ITEM}`) as HTMLInputElement).checked).toBe(false);
    const fresh = await getJobCard(card.id!);
    expect(fresh.plan?.checklist?.[0]?.done).not.toBe(true);
  });
});

describe('createConversation 失败时撤掉乐观气泡', () => {
  it('首句创建会话过程中先出现乐观气泡，失败后撤掉且原文仍在输入框', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post('*/api/v1/conversations', async () => {
        await gate;
        return HttpResponse.json(
          { code: 'INTERNAL_ERROR', message: 'boom', details: {} },
          { status: 500 },
        );
      }),
    );
    renderWithProviders(<ChatThread />);
    await screen.findByText('想聊点什么？');
    fireEvent.change(screen.getByTestId('composer'), { target: { value: '第一句' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    const bubble = await screen.findByText(
      (content, el) => el?.getAttribute('data-pending') === 'user' && content === '第一句',
    );
    expect(bubble).toBeTruthy();
    expect(screen.queryByText('想聊点什么？')).toBeNull();
    await act(async () => {
      release();
    });
    await expectCommonError();
    expect(document.querySelector('[data-pending="user"]')).toBeNull();
    expect((screen.getByTestId('composer') as HTMLTextAreaElement).value).toBe('第一句');
    expect(mockChat.state.convs).toHaveLength(0);
    expect(nav.replace).not.toHaveBeenCalled();
    expect(screen.getByText('想聊点什么？')).toBeTruthy();
  });
});
