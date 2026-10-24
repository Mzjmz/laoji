import { describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/node';
import { request } from '@/lib/api/client';
import { getAccessToken, onSessionExpired, setAccessToken } from '@/lib/api/session';
import { streamMessage, parseSseChunk } from '@/lib/api/stream';
import { ApiError, handleApiError, registerErrorSink } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { decide } from '@/components/shell/RouteGuard';

describe('API client 会话', () => {
  it('401 → /auth/refresh 一次 → 用新 token 重放', async () => {
    setAccessToken('old');
    let calls = 0;
    server.use(
      http.get('*/api/v1/me', ({ request: r }) => {
        calls++;
        return r.headers.get('authorization') === 'Bearer new'
          ? HttpResponse.json({ id: 'u1', onboarded: true })
          : HttpResponse.json({ code: 'UNAUTHORIZED', message: '' }, { status: 401 });
      }),
      http.post('*/api/v1/auth/refresh', () =>
        HttpResponse.json({ access_token: 'new', refresh_token: '', expires_at: 1 }),
      ),
    );
    expect(await request('get', '/me')).toEqual({ id: 'u1', onboarded: true });
    expect(calls).toBe(2);
    expect(getAccessToken()).toBe('new');
  });
  it('refresh 失败 → 通知会话过期（toast common.session_expired + 跳 /login），抛 401', async () => {
    const expired = vi.fn();
    onSessionExpired(expired);
    server.use(
      http.get('*/api/v1/me', () =>
        HttpResponse.json({ code: 'UNAUTHORIZED', message: '' }, { status: 401 }),
      ),
      http.post('*/api/v1/auth/refresh', () =>
        HttpResponse.json({ code: 'UNAUTHORIZED', message: '' }, { status: 401 }),
      ),
    );
    await expect(request('get', '/me')).rejects.toBeInstanceOf(ApiError);
    expect(expired).toHaveBeenCalledOnce();
    onSessionExpired(null);
  });
  it('错误体为扁平 { code, message, details }', async () => {
    const e = await request<never>(
      'get',
      '/quota?mock_error=RETRY_LIMIT&mock_details={"scope":"user"}',
    ).catch((x: ApiError) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.status).toBe(429);
    expect(e.details).toEqual({ scope: 'user' });
  });
  it('MSW 错误注入任意错误码 + 慢响应', async () => {
    const t0 = Date.now();
    const e = await request<never>('get', '/spaces?mock_error=FORBIDDEN&mock_delay=50').catch(
      (x: ApiError) => x,
    );
    expect(Date.now() - t0).toBeGreaterThanOrEqual(45);
    expect(e.status).toBe(403);
  });
  it('AC-07-5 search degraded', async () => {
    const r = await request<{ degraded: boolean }>('post', '/search?mock=search_degraded', {
      body: { q: 'x' },
    });
    expect(r.degraded).toBe(true);
  });
});

describe('handleApiError', () => {
  it('UNAUTHORIZED toast 后回登录页；QUOTA_EXCEEDED toast；红字类不 toast', () => {
    const toast = vi.fn();
    const toLogin = vi.fn();
    registerErrorSink({ toast, toLogin });
    handleApiError(new ApiError(401, { code: 'UNAUTHORIZED', message: '' }));
    expect(toast).toHaveBeenLastCalledWith('登录已过期，请重新登录', 'common.session_expired');
    expect(toLogin).toHaveBeenCalled();
    handleApiError(new ApiError(429, { code: 'QUOTA_EXCEEDED', message: '' }), 'prep', {
      功能: '岗位解析',
    });
    expect(toast).toHaveBeenCalledTimes(2);
    const r = handleApiError(
      new ApiError(400, { code: 'OTP_INVALID', message: '', details: { remaining_attempts: 2 } }),
    );
    expect(toast).toHaveBeenCalledTimes(2);
    expect(r.text).toBe('验证码错误，还可尝试 2 次');
  });
  it('未知错误兜底 common.error', () => {
    expect(handleApiError(new Error('x')).key).toBe('common.error');
  });
  it('t() 插值 {X}{n}{q}{功能}', () => {
    expect(t('auth.rate_limited', { X: 2 })).toBe('操作太频繁，请 2 分钟后再试');
    expect(t('search.empty', { q: 'flink' })).toContain('没找到「flink」');
    expect(t('quota.warn80', { 功能: '问答', n: 1 })).toBe('今天的问答还剩 1 次，明天 0 点恢复');
  });
});

describe('SSE streamMessage', () => {
  it('parseSseChunk 处理半包', () => {
    const r = parseSseChunk('event: delta\ndata: {"text":"a"}\n\nevent: del');
    expect(r.events).toEqual([{ event: 'delta', data: '{"text":"a"}' }]);
    expect(r.rest).toBe('event: del');
  });
  it('delta/citations/done', async () => {
    const out: string[] = [];
    const onDone = vi.fn();
    const onCitations = vi.fn();
    await streamMessage(
      'c1',
      { content: 'hi' },
      { onDelta: (x) => out.push(x), onDone, onCitations },
    ).done;
    expect(out.join('')).toBe('老己觉得：这是 mock 回答。');
    expect(onCitations).toHaveBeenCalledOnce();
    expect(onDone.mock.calls[0][0]).toMatchObject({ message_id: 'm1', warn80: true });
  });
  it('AC-08-4 中断：无 done 即 onError INTERRUPTED', async () => {
    const onError = vi.fn();
    const onDone = vi.fn();
    server.use(
      http.post(
        '*/api/v1/conversations/:id/messages',
        () =>
          new HttpResponse('event: delta\ndata: {"text":"a"}\n\n', {
            headers: { 'Content-Type': 'text/event-stream' },
          }),
      ),
    );
    await streamMessage('c1', { content: 'hi' }, { onError, onDone }).done;
    expect(onDone).not.toHaveBeenCalled();
    expect(onError.mock.calls[0][0].code).toBe('INTERRUPTED');
  });
  it('error 事件', async () => {
    const onError = vi.fn();
    server.use(
      http.post(
        '*/api/v1/conversations/:id/messages',
        () =>
          new HttpResponse('event: error\ndata: {"code":"AI_UPSTREAM_ERROR","message":"x"}\n\n', {
            headers: { 'Content-Type': 'text/event-stream' },
          }),
      ),
    );
    await streamMessage('c1', { content: 'hi' }, { onError }).done;
    expect(onError.mock.calls[0][0].code).toBe('AI_UPSTREAM_ERROR');
  });
});

describe('路由守卫 decide（A1）', () => {
  const e401 = new ApiError(401, { code: 'UNAUTHORIZED', message: '' });
  it.each([
    ['/knowledge', undefined, e401, 'login'],
    ['/knowledge', { onboarded: false }, null, 'onboarding'],
    ['/onboarding', { onboarded: true }, null, 'home'],
    ['/knowledge', { onboarded: true }, null, 'ok'],
    ['/login', undefined, null, 'ok'],
    ['/knowledge', undefined, null, 'pending'],
  ] as const)('%s %j → %s', (p, me, e, d) => expect(decide(p, me, e)).toBe(d));
});
