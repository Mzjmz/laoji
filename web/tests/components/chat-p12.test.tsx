// @vitest-environment jsdom
/** FE-4 P12 对话页。/chat?q= 只预填，不自动发送。 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { EXAMPLES, createConversation, updateConversation } from '@/lib/chat/api';
import { COPY } from '@/lib/generated/error-map';
import { t } from '@/lib/i18n';
import { mockChat } from '@/mocks/fe-b-chat';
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

import { ChatShell } from '@/app/chat/_components/ChatShell';
import { ChatThread } from '@/app/chat/_components/ChatThread';

const assistants = () => [...document.querySelectorAll('article[data-role="assistant"]')];

/** PRD v2.7.7 附录 F，逐字。 */
const APPENDIX_F = {
  'chat.example_1': '项目经历怎么讲才不像流水账？',
  'chat.example_2': '帮我出 3 道 Hive 调优题',
  'chat.example_3': 'Flink 反压是怎么回事？',
} as const;

const OLD_EXAMPLES = [
  '怎么准备大数据面试的项目题',
  '帮我梳理 Flink 学习路线',
  '简历里的量化成果怎么写',
];

function renderChat() {
  return renderWithProviders(
    <ChatShell>
      <ChatThread />
    </ChatShell>,
  );
}

async function send(text: string) {
  const before = assistants().length;
  fireEvent.change(screen.getByTestId('composer'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(assistants().length).toBe(before + 1));
}

beforeEach(() => {
  nav.pathname = '/chat';
  nav.reset();
  nav.push.mockClear();
  nav.replace.mockClear();
});
afterEach(() => cleanup());

describe('FE-4 P12 对话页', () => {
  it('AC-10-4 没有对话时显示 S20、wave 和 3 条示例；新建对话不发送', async () => {
    renderChat();
    const s20 = (await screen.findByText('想聊点什么？')).closest(
      '[data-cell="S20"]',
    ) as HTMLElement;
    expect(s20.querySelector('[data-pose="wave"]')).toBeTruthy();
    expect(
      [...s20.querySelectorAll('[data-copy-key]')].map((el) => el.getAttribute('data-copy-key')),
    ).toEqual([...EXAMPLES]);
    for (const key of EXAMPLES) {
      expect(COPY[key]).toBe(APPENDIX_F[key]);
      expect(t(key)).toBe(APPENDIX_F[key]);
      const btn = within(s20).getByRole('button', { name: APPENDIX_F[key] });
      expect(btn.getAttribute('data-copy-key')).toBe(key);
      expect(btn.textContent?.trim()).toBe(APPENDIX_F[key]);
    }
    expect(screen.getByRole('textbox', { name: '继续说…' })).toBeTruthy();
    expect(screen.getByTestId('char-count').textContent).toBe('0/1000');
    fireEvent.change(screen.getByTestId('composer'), { target: { value: 'a'.repeat(1001) } });
    expect(screen.getByTestId('char-count').textContent).toBe('1001/1000');
    expect(screen.getByRole('button', { name: '发送' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(within(s20).getByRole('button', { name: '新建对话' }));
    await waitFor(() => expect(document.querySelector('[data-cell="S20"]')).toBeNull());
    expect(mockChat.state.messages).toHaveLength(0);
    expect(mockChat.state.convs).toHaveLength(1);
  });

  it('AC-10-4 示例提问作为第一句发送', async () => {
    for (const key of EXAMPLES) {
      cleanup();
      mockChat.reset();
      nav.reset();
      renderChat();
      await screen.findByText('想聊点什么？');
      const text = t(key);
      fireEvent.click(screen.getByRole('button', { name: text }));
      await waitFor(() => expect(assistants().length).toBe(1));
      expect(document.body.textContent).toContain(text);
      expect(mockChat.state.messages[0]?.role).toBe('user');
      expect(mockChat.state.messages[0]?.content).toBe(text);
      expect(mockChat.state.lastSend?.content).toBe(text);
      expect(assistants()[0]?.textContent).toContain('不引用知识库');
      expect(mockChat.state.qaUsed).toBe(1);
    }
  });

  it('AC-10-4 旧示例三句不出现在 web/src', () => {
    const srcRoot = path.resolve(__dirname, '../../src');
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (ent.name === 'node_modules' || ent.name === '.next') continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (ent.isFile() && /\.(?:ts|tsx|js|jsx|mjs|json|css|md)$/.test(ent.name)) {
          const text = fs.readFileSync(full, 'utf8');
          for (const sentence of OLD_EXAMPLES) {
            if (text.includes(sentence)) {
              hits.push(`${path.relative(srcRoot, full).replaceAll('\\', '/')} ${sentence}`);
            }
          }
        }
      }
    };
    walk(srcRoot);
    expect(hits).toEqual([]);
  });

  it('/chat?q= 预填输入框且不自动发送', async () => {
    const qs = new URLSearchParams();
    qs.set('q', '怎么准备大数据面试');
    nav.reset(qs.toString());
    renderChat();
    await screen.findByText('想聊点什么？');
    expect((screen.getByTestId('composer') as HTMLTextAreaElement).value).toBe(
      '怎么准备大数据面试',
    );
    expect(mockChat.state.convs).toHaveLength(0);
    expect(mockChat.state.messages).toHaveLength(0);
  });

  it('AC-10-1 发送第一句后标题出现在「今天」', async () => {
    renderChat();
    await screen.findByText('想聊点什么？');
    await send('你好世界这是一个很长的问题呀');
    expect(
      await screen.findByRole('heading', { level: 1, name: '关于你好世界这是一个很长的问' }),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: '今天' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '关于你好世界这是一个很长的问' })).toBeTruthy();
  });

  it('AC-10-2 打开引用知识库后回答带 [n]，关闭后不再编号', async () => {
    renderChat();
    await screen.findByText('想聊点什么？');
    const box = screen.getByRole('checkbox', { name: '引用知识库' }) as HTMLInputElement;
    fireEvent.click(box);
    expect(box.checked).toBe(true);
    await send('数据倾斜怎么办');
    expect(assistants()[0]?.querySelector('a[data-cite="1"]')).toBeTruthy();
    fireEvent.click(box);
    await waitFor(() => expect(mockChat.state.convs[0]?.use_kb).toBe(false));
    await send('再随便说一句');
    const last = assistants().at(-1)!;
    expect(last.textContent).toContain('不引用知识库');
    expect(last.querySelector('[data-cite]')).toBeNull();
  });

  it('AC-10-3 搜索只显示匹配会话；无匹配时提示没有匹配的会话', async () => {
    const today = await createConversation({ type: 'chat', use_kb: false });
    const older = await createConversation({ type: 'chat', use_kb: false });
    const reading = await createConversation({ type: 'reading', book_title: '不该出现的书' });
    await updateConversation(today.id!, { title: 'Flink 路线' });
    await updateConversation(older.id!, { title: '简历量化' });
    mockChat.backdate(older.id!);
    renderChat();
    expect(await screen.findByRole('heading', { name: '今天' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: '更早' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '不该出现的书' })).toBeNull();
    expect(reading.id).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索会话' }), {
      target: { value: 'Flink' },
    });
    expect(await screen.findByRole('button', { name: 'Flink 路线' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '简历量化' })).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索会话' }), {
      target: { value: '没有这回事' },
    });
    expect(await screen.findByText('没有匹配的会话')).toBeTruthy();
  });

  it('重命名和删除会话后列表跟着变', async () => {
    const c = await createConversation({ type: 'chat', use_kb: false });
    await updateConversation(c.id!, { title: '待改的会话' });
    nav.reset(`c=${c.id}`);
    renderChat();
    const row = (await screen.findByRole('button', { name: '待改的会话' })).closest(
      'li',
    ) as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: '会话菜单' }));
    fireEvent.click(within(row).getByRole('button', { name: '重命名' }));
    fireEvent.change(screen.getByRole('textbox', { name: '会话标题' }), {
      target: { value: '改名之后' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('button', { name: '改名之后' })).toBeTruthy();
    const row2 = screen.getByRole('button', { name: '改名之后' }).closest('li') as HTMLElement;
    fireEvent.click(within(row2).getByRole('button', { name: '会话菜单' }));
    fireEvent.click(within(row2).getByRole('button', { name: '删除' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '删除' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '改名之后' })).toBeNull());
  });

  it('AC-08-4 对话页中断后提示 qa.interrupted，重试带 retry_of 且此前不计次', async () => {
    renderChat();
    await screen.findByText('想聊点什么？');
    mockChat.arm({ scenario: 'interrupt' });
    await send('这句话会被中断');
    expect(document.body.textContent).toContain('生成到一半');
    expect(document.querySelector('[data-copy-key="qa.interrupted"]')?.textContent).toContain(
      '生成中断，本次不计次数',
    );
    expect(mockChat.state.qaUsed).toBe(0);
    const interrupted = mockChat.state.messages.find((m) => m.status === 'interrupted');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(mockChat.state.lastSend?.retry_of).toBe(interrupted?.id));
    await waitFor(() => expect(mockChat.state.qaUsed).toBe(1));
  });
});
