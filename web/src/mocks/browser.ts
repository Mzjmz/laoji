import { setupWorker } from 'msw/browser';
import { allHandlers as handlers } from './index';
export const worker = setupWorker(...handlers);
