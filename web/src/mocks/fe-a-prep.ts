/**
 * 面试准备 mock 的对外入口。
 * 状态、生成、上传和路由拆在 mocks/prep，这里只再导出测试要用的面。
 */
import { mockPrep as prepControl } from './prep/control';

export { endOfShanghaiDay } from './prep/state';
export { prepHandlers } from './prep/handlers';
export { mockPrep } from './prep/control';

export function resetPrepMock() {
  prepControl.reset();
}
