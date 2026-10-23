import { Button } from '@/components/ui/Button';
export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-4 p-8">
      <h1 className="text-title font-num text-ink">老己</h1>
      <p className="text-sm text-fg-2">FE-1 脚手架。页面由 FE-2～FE-7 实现。</p>
      <Button>开始</Button>
    </main>
  );
}
