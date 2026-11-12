'use client';
import { t } from '@/lib/i18n';
import type { PrepCard } from '@/lib/prep/types';
import { TRACK } from './model';

function Bone({ className }: { className: string }) {
  return <div aria-hidden className={`h-3 rounded-pill bg-muted ${className}`} />;
}

/** 生成中且还没有拆解正文时，用骨架铺满右栏下半。1920 才多一组匹配依据。 */
function AnalysisSkeleton() {
  return (
    <div data-testid="analysis-skeleton" className="flex w-full flex-col gap-4">
      <section className="w-full rounded bg-card p-4 shadow-card">
        <h2 className="mb-3 text-base text-ink">岗位要求</h2>
        <p className="mb-2 text-sm text-fg-2">核心解读</p>
        <Bone className="mb-2 w-full" />
        <Bone className="mb-2 w-4/5" />
        <Bone className="mb-4 w-3/5" />
        <p className="mb-2 text-sm text-fg-2">硬技能</p>
        <div className="mb-4 flex gap-2">
          <Bone className="w-16" />
          <Bone className="w-14" />
          <Bone className="w-20" />
          <Bone className="w-12" />
        </div>
        <p className="mb-2 text-sm text-fg-2">软技能</p>
        <div className="flex gap-2">
          <Bone className="w-16" />
          <Bone className="w-14" />
          <Bone className="w-12" />
        </div>
      </section>
      <section>
        <h2 className="mb-3 text-base text-ink">发展方向</h2>
        <div className="grid grid-cols-3 gap-4">
          {[0, 1, 2].map((key) => (
            <div key={key} aria-hidden className="rounded bg-card p-4 shadow-card">
              <Bone className="mb-3 w-16" />
              <Bone className="mb-2 w-full" />
              <Bone className="w-4/5" />
            </div>
          ))}
        </div>
      </section>
      <section
        data-testid="match-basis-skeleton"
        className="hidden w-full rounded bg-card p-4 shadow-card min-[1600px]:block"
      >
        <h2 className="mb-3 text-base text-ink">匹配依据</h2>
        <Bone className="mb-2 w-full" />
        <Bone className="mb-2 w-11/12" />
        <Bone className="w-4/5" />
      </section>
    </div>
  );
}

type Truth = NonNullable<NonNullable<PrepCard['breakdown']>['truth']>;

function filled(lines: string[] | undefined) {
  return (lines ?? []).map((line) => line.trim()).filter((line) => line.length > 0);
}

/** 缺字段或整段为空时不画标题。开关关闭时接口不带回 truth。 */
function TruthBoard({ truth }: { truth: Truth | undefined }) {
  if (!truth) return null;
  const strengths = filled(truth.strengths);
  const challenges = filled(truth.challenges);
  const advice = truth.advice?.trim() ?? '';
  if (strengths.length === 0 && challenges.length === 0 && advice.length === 0) return null;
  return (
    <section className="mt-3" data-testid="truth">
      <h3 className="mb-2 text-sm text-ink">岗位真相局</h3>
      <div>
        {strengths.length > 0 && (
          <div>
            <h4 className="text-sm text-ink">优势</h4>
            <ul>
              {strengths.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        )}
        {challenges.length > 0 && (
          <div>
            <h4 className="text-sm text-ink">挑战</h4>
            <ul>
              {challenges.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        )}
        {advice.length > 0 && (
          <div>
            <h4 className="text-sm text-ink">避雷建议</h4>
            <p>{advice}</p>
          </div>
        )}
      </div>
    </section>
  );
}

export function AnalysisView({ card }: { card: PrepCard }) {
  const running = card.phase === 'running' || card.analyze_status === 'generating';
  const hard = card.breakdown?.skills?.filter((s) => s.kind === 'hard') ?? [];
  const soft = card.breakdown?.skills?.filter((s) => s.kind !== 'hard') ?? [];
  // 用户停止的 last_error 已是 common.stopped，由岗位卡舞台显示。这里不要改写成 qa.interrupted，也不要再叠一句失败。
  const stopped = card.last_error === 'common.stopped';
  return (
    <div className="w-full">
      {running && !card.breakdown && <AnalysisSkeleton />}
      {card.analyze_status === 'failed' && !stopped && (
        <p data-cell="J5" data-copy-key="prep.failed" className="mb-3 text-sm text-fg-2">
          {t('prep.failed')}
        </p>
      )}
      {card.analyze_status === 'partial' && !stopped && (
        <p data-cell="J10" data-copy-key="prep.step_failed" className="mb-3 text-sm text-fg-2">
          {t('prep.step_failed')}
        </p>
      )}
      {card.breakdown && (
        <article data-testid="breakdown" className="rounded bg-card p-4 shadow-card">
          <h2 className="mb-2 text-base text-ink">岗位拆解</h2>
          <p className="text-sm text-fg-2">一句话：{card.breakdown.summary}</p>
          {hard.length > 0 && (
            <section className="mt-3">
              <h3 className="mb-2 text-sm text-ink">硬实力 · 权重</h3>
              <ul className="flex flex-wrap gap-2">
                {hard.map((s) => (
                  <li key={s.name} data-kind="hard" className="rounded-pill bg-muted px-2 text-xs">
                    硬实力 {s.name}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {soft.length > 0 && (
            <section className="mt-3">
              <h3 className="mb-2 text-sm text-ink">软实力</h3>
              <ul className="flex flex-wrap gap-2">
                {soft.map((s) => (
                  <li key={s.name} data-kind="soft" className="rounded-pill bg-muted px-2 text-xs">
                    软实力 {s.name}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <h3 className="mb-2 mt-3 text-sm text-ink">职业发展三条线</h3>
          <ol className="list-decimal pl-5 text-sm" data-testid="career-paths">
            {card.breakdown.career_paths?.map((p) => (
              <li key={p.track}>
                {p.track ? TRACK[p.track] : ''} {p.desc}
              </li>
            ))}
          </ol>
          <TruthBoard truth={card.breakdown.truth} />
          {card.analyze_status !== 'failed' && (
            <p data-copy-key="ai.disclaimer" className="mt-3 text-xs text-fg-3">
              {t('ai.disclaimer')}
            </p>
          )}
        </article>
      )}
    </div>
  );
}
