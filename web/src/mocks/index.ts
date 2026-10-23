/**
 * MSW 总入口：其他线的 handler 在这里前置合并（先匹配者生效），有状态 mock 注册 reset。
 * browser.ts / node.ts 都从这里取 allHandlers。
 */
import type { HttpHandler } from 'msw';
import { handlers, registerMockReset } from './handlers';
import { authHandlers, mockAuth } from '@/mocks/fe-b-auth';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';

registerMockReset(() => {
  mockAuth.reset();
  mockKnowledge.reset();
});
export const allHandlers: HttpHandler[] = [
  handlers[0],
  ...authHandlers,
  ...knowledgeHandlers,
  ...handlers.slice(1),
];
