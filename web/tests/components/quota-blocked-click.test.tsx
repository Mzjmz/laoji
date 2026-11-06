// @vitest-environment jsdom
/**
 * T54-04：次数用尽时点击仍上报 quota_blocked_click。
 * 按钮保持 disabled。包装层接收 click。即将开放的灰步不报。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { KnowledgeShell } from '@/app/knowledge/_components/KnowledgeShell';
import { EntryList } from '@/app/knowledge/_components/EntryList';
import { GenerateStep } from '@/components/ppt/GenerateStep';
import { CardStage } from '@/components/prep/CardStage';
import { PrepApp } from '@/components/prep/PrepApp';
import { QuestionsView } from '@/components/prep/QuestionsView';
import { mockPrep } from '@/mocks/fe-a-prep';
import { server } from '@/mocks/node';
import type { PrepCard } from '@/lib/prep/types';
import { _queue, _resetTrack, type TrackedEvent } from '@/lib/track';
import { renderWithProviders } from './render-with-providers';

vi.mock('next/navigation', () => ({
  usePathname: () => '/prep',
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children?: ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

function quota(rows: { key: string; remaining: number; limit: number }[]) {
  return http.get('*/api/v1/quota', () =>
    HttpResponse.json({
      date: '2026-10-28',
      reset_at: '2026-10-28T16:00:00.000Z',
      items: rows.map((row) => ({
        key: row.key,
        used: row.limit - row.remaining,
        reserved: 0,
        limit: row.limit,
        remaining: row.remaining,
        warn80: false,
      })),
    }),
  );
}

function blocked(): TrackedEvent[] {
  return _queue().filter((event) => event.name === 'quota_blocked_click');
}

function watchPost(part: string) {
  const hits: string[] = [];
  const onStart = ({ request }: { request: Request }) => {
    if (request.method === 'POST' && request.url.includes(part))
      hits.push(new URL(request.url).pathname);
  };
  server.events.on('request:start', onStart);
  return {
    hits,
    stop: () => server.events.removeListener('request:start', onStart),
  };
}

beforeEach(() => {
  _resetTrack();
});

afterEach(() => {
  cleanup();
  _resetTrack();
});

describe('quota_blocked_click', () => {
  it('PPT 次数用尽点击上报 ppt_daily，仍有次数不报', () => {
    const onGenerate = vi.fn();
    const view = renderWithProviders(
      <GenerateStep status="draft" remaining={0} onGenerate={onGenerate} />,
    );
    const blockedButton = screen.getByRole('button', { name: '生成' }) as HTMLButtonElement;
    expect(blockedButton.disabled).toBe(true);
    fireEvent.click(blockedButton);
    fireEvent.click(blockedButton);
    expect(onGenerate).not.toHaveBeenCalled();
    expect(blocked().map((event) => event.props)).toEqual([
      { key: 'ppt_daily' },
      { key: 'ppt_daily' },
    ]);

    view.rerender(<GenerateStep status="draft" remaining={2} onGenerate={onGenerate} />);
    _resetTrack();
    const open = screen.getByRole('button', { name: '生成' }) as HTMLButtonElement;
    expect(open.disabled).toBe(false);
    fireEvent.click(open);
    expect(onGenerate).toHaveBeenCalledTimes(1);
    expect(blocked()).toEqual([]);

    view.rerender(<GenerateStep status="generating" remaining={2} onGenerate={onGenerate} />);
    _resetTrack();
    fireEvent.click(screen.getByRole('button', { name: '生成' }));
    expect(onGenerate).toHaveBeenCalledTimes(1);
    expect(blocked()).toEqual([]);
  });

  it('岗位解析次数用尽点击上报 jobprep，仍有次数不报', async () => {
    const card = mockPrep.seed({ title: '满额岗', analyze_status: 'none' });
    server.use(quota([{ key: 'jobprep_daily', remaining: 0, limit: 10 }]));
    renderWithProviders(<CardStage id={card.id!} view="analysis" pollMs={60_000} />);
    const button = (await screen.findByTestId('generate')) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(true));
    const posts = watchPost('/breakdown');
    fireEvent.click(button);
    expect(blocked().map((event) => event.props)).toEqual([{ key: 'jobprep' }]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(posts.hits).toEqual([]);
    posts.stop();
  });

  it('岗位解析仍有次数时生成不报 quota_blocked_click', async () => {
    const card = mockPrep.seed({ title: '有额度', analyze_status: 'none' });
    server.use(quota([{ key: 'jobprep_daily', remaining: 8, limit: 10 }]));
    renderWithProviders(<CardStage id={card.id!} view="analysis" pollMs={60_000} />);
    const button = (await screen.findByTestId('generate')) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    const posts = watchPost('/breakdown');
    fireEvent.click(button);
    expect(blocked()).toEqual([]);
    await waitFor(() => expect(posts.hits.length).toBe(1));
    posts.stop();
  });

  it('押题次数用尽点击上报 questions_daily，仍有次数不报', async () => {
    const card = mockPrep.seed({
      title: '押题岗',
      analyze_status: 'ready',
      questions_status: 'none',
    });
    server.use(quota([{ key: 'questions_daily', remaining: 0, limit: 5 }]));
    renderWithProviders(<QuestionsView card={card as PrepCard} />);
    const button = (await screen.findByTestId('questions-generate')) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(true));
    expect(button.getAttribute('data-cell')).toBe('S36');
    const posts = watchPost('/questions');
    fireEvent.click(button);
    expect(blocked().map((event) => event.props)).toEqual([{ key: 'questions_daily' }]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(posts.hits).toEqual([]);
    posts.stop();

    cleanup();
    _resetTrack();
    mockPrep.setQuestionsEnabled(true);
    server.use(quota([{ key: 'questions_daily', remaining: 4, limit: 5 }]));
    renderWithProviders(<QuestionsView card={card as PrepCard} />);
    const again = (await screen.findByTestId('questions-generate')) as HTMLButtonElement;
    await waitFor(() => expect(again.disabled).toBe(false));
    const open = watchPost('/questions');
    fireEvent.click(again);
    expect(blocked()).toEqual([]);
    await waitFor(() => expect(open.hits.length).toBe(1));
    open.stop();
  });

  it('整理次数用尽点击上报 organize_daily，仍有次数不报', async () => {
    server.use(quota([{ key: 'organize_daily', remaining: 0, limit: 30 }]));
    renderWithProviders(
      <KnowledgeShell>
        <EntryList />
      </KnowledgeShell>,
    );
    fireEvent.click(await screen.findByTestId('open-drawer'));
    fireEvent.change(screen.getByTestId('drawer-text'), { target: { value: '一段笔记' } });
    const button = (await screen.findByTestId('organize')) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(true));
    expect(button.dataset.cell).toBe('S36');
    const posts = watchPost('/organize');
    fireEvent.click(button);
    expect(blocked().map((event) => event.props)).toEqual([{ key: 'organize_daily' }]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(posts.hits).toEqual([]);
    posts.stop();

    cleanup();
    _resetTrack();
    server.use(quota([{ key: 'organize_daily', remaining: 12, limit: 30 }]));
    renderWithProviders(
      <KnowledgeShell>
        <EntryList />
      </KnowledgeShell>,
    );
    fireEvent.click(await screen.findByTestId('open-drawer'));
    fireEvent.change(screen.getByTestId('drawer-text'), { target: { value: '一段笔记' } });
    const open = (await screen.findByTestId('organize')) as HTMLButtonElement;
    await waitFor(() => expect(open.disabled).toBe(false));
    const sent = watchPost('/organize');
    fireEvent.click(open);
    expect(blocked()).toEqual([]);
    await waitFor(() => expect(sent.hits.length).toBe(1));
    sent.stop();
  });

  it('即将开放灰步不报 quota_blocked_click', async () => {
    mockPrep.setQuestionsEnabled(false);
    renderWithProviders(<PrepApp />);
    await screen.findByTestId('prep-steps');
    _resetTrack();
    for (const step of [2, 3, 4, 5]) fireEvent.click(screen.getByTestId(`step-${step}`));
    expect(blocked()).toEqual([]);
  });
});
