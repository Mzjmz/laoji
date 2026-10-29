import { setupWorker } from 'msw/browser';
import { allHandlers } from './index';
import { pptHandlers } from './ppt-handlers';

/**
 * 注入器仍最先。pptHandlers 只挂在浏览器 worker 上，不进 handlers.ts，
 * 单测默认桩不变；e2e 才能创建项目、出大纲并生成。
 */
export const worker = setupWorker(allHandlers[0]!, ...pptHandlers, ...allHandlers.slice(1));
