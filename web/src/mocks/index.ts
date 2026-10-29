/**
 * MSW 总入口：其他线的 handler 在这里前置合并（先匹配者生效），有状态 mock 注册 reset。
 * browser.ts / node.ts 都从这里取 allHandlers。
 */
import type { HttpHandler } from 'msw';
import { handlers, registerMockReset } from './handlers';
import { authHandlers, mockAuth } from '@/mocks/fe-b-auth';
import { mockPrep, prepHandlers } from '@/mocks/fe-a-prep';
import { resumeLibrary } from '@/lib/prep/resumes';
import { chatHandlers, mockChat } from '@/mocks/fe-b-chat';
import { knowledgeHandlers, mockKnowledge } from '@/mocks/fe-b-knowledge';
import { exportHandlers, resetExportMock } from './export-handlers';

registerMockReset(() => mockAuth.reset());
registerMockReset(() => mockPrep.reset());
registerMockReset(() => resumeLibrary.reset());
registerMockReset(() => mockKnowledge.reset());
registerMockReset(() => mockChat.reset());
registerMockReset(resetExportMock);
/** prep 与导出场景放在通用桩之前，先匹配者生效。injector 仍最前，?mock_error 继续可用。 */
export const allHandlers: HttpHandler[] = [
  handlers[0],
  ...exportHandlers,
  ...prepHandlers,
  ...authHandlers,
  ...chatHandlers,
  ...knowledgeHandlers,
  ...handlers.slice(1),
];
