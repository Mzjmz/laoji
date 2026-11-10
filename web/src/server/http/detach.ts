import { after } from 'next/server';

const detachSlot: { fn: ((job: Promise<unknown>) => void) | null } = { fn: null };

/** 测试替身。不设置时走 next/server after；请求外 after 会抛。 */
export function setDetachSchedule(fn: ((job: Promise<unknown>) => void) | null): void {
  detachSlot.fn = fn;
}

export function gate<T>(): { promise: Promise<T>; ok: (value: T) => void } {
  let ok!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    ok = resolve;
  });
  return { promise, ok };
}

/**
 * 受理回调先到就返回那张卡，模型继续在 after 里跑。
 * 测试没有请求作用域时 after 抛出，改等任务结束，响应仍是跑完的结果。
 */
export async function respondAccepted<T, A = T>(task: Promise<T>, accepted: Promise<A>): Promise<T | A> {
  let detached = false;
  try {
    const run =
      detachSlot.fn ??
      ((job: Promise<unknown>) => {
        after(() => {
          void job.catch(() => undefined);
        });
      });
    run(task);
    detached = true;
  } catch {
    detached = false;
  }
  if (!detached) return task;
  void task.catch(() => undefined);
  return Promise.race([accepted, task]);
}
