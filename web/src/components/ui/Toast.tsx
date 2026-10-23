'use client';
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';

interface ToastItem {
  id: number;
  text: string;
  copyKey?: string;
}
type ToastFn = (text: string, copyKey?: string) => void;
const Ctx = createContext<ToastFn>(() => {});
/** 全局轻提示（S39 等）：顶部居中，3 秒自动消失，role=status。 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const toast = useCallback<ToastFn>((text, copyKey) => {
    const id = ++seq.current;
    setItems((xs) => [...xs.filter((x) => x.text !== text), { id, text, copyKey }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), 3000);
  }, []);
  return (
    <Ctx.Provider value={toast}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 top-4 z-50 flex flex-col items-center gap-2 px-4">
        {items.map((x) => (
          <div
            key={x.id}
            role="status"
            data-copy-key={x.copyKey}
            className="pointer-events-auto rounded-pill bg-ink px-6 py-2 text-sm text-white shadow-card"
          >
            {x.text}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
export const useToast = () => useContext(Ctx);
