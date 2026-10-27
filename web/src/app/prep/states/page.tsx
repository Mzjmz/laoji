import { PrepStateBoard } from '@/components/prep/StateCells';
import './board.css';

export default function PrepStatesPage() {
  return (
    <main>
      <h1 className="prep-states-title">面试准备状态</h1>
      <PrepStateBoard />
    </main>
  );
}
