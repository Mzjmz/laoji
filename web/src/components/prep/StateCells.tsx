'use client';
/* eslint-disable @next/next/no-img-element -- 状态板角色图标是 design-v7 静态 PNG */
import type { CSSProperties, ReactNode } from 'react';
import { XiaojiMini, XiaojiPose, type Pose } from '@/components/ui/Xiaoji';
import { t, type CopyKey } from '@/lib/i18n';

/** prep-states 30 格：S30、S36、J1–J26（J16、J19 分 a/b）。失败和引导态不放小己。 */
export const PREP_CELL_IDS = [
  'S30',
  'S36',
  'J1',
  'J2',
  'J3',
  'J4',
  'J5',
  'J6',
  'J7',
  'J8',
  'J9',
  'J10',
  'J11',
  'J12',
  'J13',
  'J14',
  'J15',
  'J16a',
  'J16b',
  'J17',
  'J18',
  'J19a',
  'J19b',
  'J20',
  'J21',
  'J22',
  'J23',
  'J24',
  'J25',
  'J26',
] as const;
export type PrepCellId = (typeof PREP_CELL_IDS)[number];

type PoseKind = Pose | 'mini' | 'none';
const SPEC: Record<PrepCellId, { pose: PoseKind; copies: CopyKey[]; notes?: string[] }> = {
  S30: { pose: 'none', copies: ['prep.no_card'] },
  S36: { pose: 'none', copies: ['quota.exhausted'] },
  J1: { pose: 'none', copies: ['prep.match_no_resume', 'prep.upload_resume_cta'] },
  J2: { pose: 'none', copies: ['prep.match_guide'], notes: ['上传简历', '写自述', '去记录'] },
  J3: { pose: 'none', copies: ['prep.q_generic'] },
  J4: { pose: 'think', copies: ['prep.generating'] },
  J5: { pose: 'none', copies: ['prep.failed'] },
  J6: { pose: 'none', copies: ['prep.jd_too_short', 'prep.self_intro_limit'] },
  J7: { pose: 'happy', copies: ['prep.match_high'] },
  J8: { pose: 'none', copies: ['prep.too_fast'] },
  J9: { pose: 'none', copies: [], notes: ['新建岗位卡'] },
  J10: { pose: 'none', copies: ['prep.step_failed'], notes: ['重试此步', '0%'] },
  J11: { pose: 'none', copies: ['prep.upload_hint'] },
  J12: { pose: 'none', copies: ['prep.match_low_conf'] },
  J13: { pose: 'none', copies: ['prep.cross_border'] },
  J14: {
    pose: 'none',
    copies: ['prep.resume_redact_failed', 'prep.match_no_resume'],
    notes: ['重新上传'],
  },
  J15: { pose: 'none', copies: ['prep.job_cards_full'] },
  J16a: { pose: 'none', copies: ['prep.retry_limit_card'], notes: ['重新生成'] },
  J16b: { pose: 'none', copies: ['prep.retry_limit_user'], notes: ['重新生成'] },
  J17: { pose: 'none', copies: ['prep.resume_pending'] },
  J18: { pose: 'none', copies: ['prep.delete_card_confirm'] },
  J19a: { pose: 'none', copies: ['prep.resume_updated'] },
  J19b: { pose: 'none', copies: ['prep.resume_updated_free'] },
  J20: { pose: 'none', copies: ['prep.card_deleted'] },
  J21: { pose: 'none', copies: ['prep.resume_parse_failed'], notes: ['重新上传'] },
  J22: { pose: 'none', copies: ['prep.resume_delete_confirm'] },
  J23: { pose: 'none', copies: ['prep.retry_expired'], notes: ['重新生成'] },
  J24: { pose: 'none', copies: ['prep.task_in_progress'] },
  J25: { pose: 'none', copies: ['prep.regenerate_confirm'], notes: ['取消', '确认'] },
  J26: { pose: 'none', copies: ['prep.resume_upload_disabled'] },
};

function copyText(key: CopyKey) {
  if (key === 'quota.exhausted' || key === 'quota.warn80')
    return t(key, { 功能: '岗位解析', n: 0 });
  return t(key);
}

/** design-v7 格位：列 x 24/376/728/1080，宽 336；行 y 含卡片阴影边界。 */
const COL_X = [24, 376, 728, 1080] as const;
const ROW_Y = [
  [75, 316],
  [338, 579],
  [601, 1004],
  [1026, 1413],
  [1435, 1757],
  [1779, 2014],
  [2036, 2443],
  [2465, 2833],
] as const;
const GRID: readonly (readonly PrepCellId[])[] = [
  ['S30', 'J1', 'J12', 'J2'],
  ['J3', 'J4', 'J5', 'J6'],
  ['J7', 'J8', 'J9', 'J10'],
  ['J11', 'J14', 'J15', 'J16a'],
  ['J16b', 'J17', 'J13', 'J18'],
  ['J19a', 'J19b', 'J20', 'J21'],
  ['J22', 'J23', 'J24', 'J25'],
  ['J26', 'S36'],
];

const PLACEMENT: Record<PrepCellId, CSSProperties> = GRID.reduce(
  (acc, row, ri) => {
    const [y0, y1] = ROW_Y[ri] ?? [0, 0];
    row.forEach((id, ci) => {
      acc[id] = { left: COL_X[ci], top: y0, width: 336, height: y1 - y0 };
    });
    return acc;
  },
  {} as Record<PrepCellId, CSSProperties>,
);

function WarnIcon({ size = 12, stroke = 'var(--pink)' }: { size?: number; stroke?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={stroke}
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M12 3 2 20h20zM12 10v4M12 17h0" />
    </svg>
  );
}

function MarkIcon({ stroke }: { stroke: string }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke={stroke}
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="m5 12 5 5 9-10" />
    </svg>
  );
}

function PlusIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
      <path d="M14 3v6h6" />
    </svg>
  );
}

function InfoIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8h.01M11 12h1v5h1" />
    </svg>
  );
}

function RoleIcon({ src }: { src: string }) {
  return <img className="role" src={src} alt="" width={24} height={24} />;
}

/** 三颗加载珠。静止帧三颗都在，截图关动画或 reduced-motion 时不会空一帧。 */
function LoadingBeads() {
  return (
    <span className="beads" data-loading-dots="" aria-hidden="true">
      <span className="bead bead-blue" data-bead="blue" />
      <span className="bead bead-pink" data-bead="pink" />
      <span className="bead bead-orange" data-bead="orange" />
    </span>
  );
}

function Frame({
  id,
  sub,
  title,
  children,
}: {
  id: PrepCellId;
  sub: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <section data-cell={id} data-testid="prep-cell" className="st" style={PLACEMENT[id]}>
      <div className="fx ac g8">
        <span className="sid">{id}</span>
        <span className="m">{title}</span>
      </div>
      <div className="f12 c2">{sub}</div>
      {children}
    </section>
  );
}

function CellS30() {
  return (
    <Frame id="S30" title="还没有岗位卡" sub="prep.no_card · 面试准备首页空态">
      <div className="fc ac g8 center">
        <XiaojiPose pose="empty" size={64} className="illu" />
        <div className="m" data-copy-key="prep.no_card">
          {t('prep.no_card')}
        </div>
        <div className="f12 c3" />
      </div>
      <span className="btn pri">新建岗位卡</span>
    </Frame>
  );
}

function CellJ1() {
  return (
    <Frame
      id="J1"
      title="无简历（P0）"
      sub="出分但浅色；prep.match_no_resume + prep.upload_resume_cta"
    >
      <div className="fx ac g16">
        <div className="fc ac score">
          <span className="f28 num c3">64</span>
          <span className="f12 c3">/ 100</span>
        </div>
        <div className="fc g8">
          <span className="tag t-or" data-copy-key="prep.match_no_resume">
            {t('prep.match_no_resume')}
          </span>
          <span className="f12 c3">依据：自述 + 知识库条目</span>
        </div>
      </div>
      <span className="btn pri" data-copy-key="prep.upload_resume_cta">
        {t('prep.upload_resume_cta')}
      </span>
    </Frame>
  );
}

function CellJ12() {
  return (
    <Frame
      id="J12"
      title="有简历 · 低置信度（P0）"
      sub="basis=resume 且 confidence=low 时才标 prep.match_low_conf"
    >
      <div className="fx ac g16">
        <div className="fc ac score">
          <span className="f28 num c3">64</span>
          <span className="f12 c3">/ 100</span>
        </div>
        <div className="fc g8">
          <span className="tag muted" data-copy-key="prep.match_low_conf">
            {t('prep.match_low_conf')}
          </span>
          <span className="f12 c3">依据：简历 + 条目，有效证据技能 &lt; 3</span>
        </div>
      </div>
      <div className="cite f12 pad">简历 ·「[姓名] 负责离线数仓建设 3 年」</div>
    </Frame>
  );
}

function CellJ2() {
  return (
    <Frame
      id="J2"
      title="简历 / 知识库 / 自述都没有 · 匹配度（P0）"
      sub="不显示分数，改引导态 prep.match_guide"
    >
      <div className="cite block" data-copy-key="prep.match_guide">
        {t('prep.match_guide')}
      </div>
      <div className="fx g8">
        <span className="btn pri">上传简历</span>
        <span className="btn">写自述</span>
        <span className="btn">去记录</span>
      </div>
      <span className="f12 c3">仍显示岗位拆解与备战清单</span>
    </Frame>
  );
}

function CellJ3() {
  return (
    <Frame
      id="J3"
      title="简历 / 知识库 / 自述都没有 · 押题（P1）"
      sub="prep.q_generic · 押题照常生成，整体标注"
    >
      <span className="tag t-pk" data-copy-key="prep.q_generic">
        {t('prep.q_generic')}
      </span>
      <div className="cite f12 pad">Hive 数据倾斜如何定位与处理？</div>
      <div className="cite f12 pad">Spark 宽依赖为什么会切分 Stage？</div>
      <span className="f12 c3">补充自述或知识后可重新生成（计次）</span>
    </Frame>
  );
}

function CellJ4() {
  return (
    <Frame id="J4" title="生成中" sub="prep.generating · 匹配为异步后台调用">
      <div className="fc ac g8 center">
        <XiaojiPose pose="think" size={64} className="illu" />
        <div className="m" data-copy-key="prep.generating">
          {t('prep.generating')}
        </div>
        <LoadingBeads />
      </div>
    </Frame>
  );
}

function CellJ5() {
  return (
    <Frame id="J5" title="生成失败" sub="prep.failed · 失败退回次数">
      <div className="cite block" data-copy-key="prep.failed">
        {t('prep.failed')}
      </div>
      <span className="btn pri">重试</span>
    </Frame>
  );
}

function CellJ6() {
  return (
    <Frame
      id="J6"
      title="JD 过短 / 自述超长"
      sub="prep.jd_too_short / prep.self_intro_limit · 新建岗位卡校验"
    >
      <div className="inp">负责数据开发</div>
      <span className="err-t" data-copy-key="prep.jd_too_short">
        <WarnIcon />
        {t('prep.jd_too_short')}
      </span>
      <div className="inp">自述 · 501/500</div>
      <span className="err-t" data-copy-key="prep.self_intro_limit">
        <WarnIcon />
        {t('prep.self_intro_limit')}
      </span>
    </Frame>
  );
}

function CellJ7() {
  return (
    <Frame
      id="J7"
      title="匹配度 ≥80 · happy（P0）"
      sub="有简历（basis=resume）且 ≥80 时显示 happy + prep.match_high；其余不放小己"
    >
      <div className="fx ac g16">
        <div className="fc ac score hot">
          <span className="f28 num cp">86</span>
          <span className="f12 c3">/ 100</span>
        </div>
        <XiaojiPose pose="happy" size={64} className="illu" />
        <span className="f12 c2 f1" data-copy-key="prep.match_high">
          {t('prep.match_high')}
        </span>
      </div>
    </Frame>
  );
}

/** design-v7 的 `.btn.dis` 是置灰。用例读的是 button.disabled，所以这些格用真按钮。 */
function StateBtn({
  className,
  disabled = false,
  label,
  children,
}: {
  className: string;
  disabled?: boolean;
  /** 可访问名称与可见文案不同时才传。 */
  label?: string;
  children: ReactNode;
}) {
  return (
    <button type="button" className={className} disabled={disabled} aria-label={label}>
      {children}
    </button>
  );
}

function CellJ8() {
  return (
    <Frame id="J8" title="生成太频繁" sub="prep.too_fast · 频控每分钟 2 次，不计次">
      <span className="err-t" data-copy-key="prep.too_fast">
        <WarnIcon />
        {t('prep.too_fast')}
      </span>
      <StateBtn className="btn dis" disabled>
        重新生成
      </StateBtn>
    </Frame>
  );
}

function RoleRow({
  src,
  title,
  meta,
  on,
}: {
  src: string;
  title: string;
  meta: string;
  on?: boolean;
}) {
  return (
    <div className={on ? 'fx ac g8 opt-row on' : 'fx ac g8 opt-row'}>
      <RoleIcon src={src} />
      <div className="f1">
        <div className="m clamp">{title}</div>
        <div className="f12 c3">{meta}</div>
      </div>
      {on ? <MarkIcon stroke="var(--primary)" /> : null}
    </div>
  );
}

function CellJ9() {
  return (
    <Frame id="J9" title="岗位卡切换器 · 展开" sub="无提示文案（纯交互） · 多张卡切换 + 新建入口">
      <div className="fx ac g8 switcher">
        <RoleIcon src="/assets/role-bigdata.png" />
        <div className="f1">
          <div className="f12 c3">当前岗位</div>
          <div className="m clamp">大数据开发工程师 · 示例科技</div>
        </div>
        <span className="c3">▴</span>
      </div>
      <div className="card menu">
        <RoleRow
          src="/assets/role-bigdata.png"
          title="大数据开发工程师"
          meta="示例科技 · 杭州"
          on
        />
        <RoleRow src="/assets/role-dw.png" title="数据仓库工程师" meta="示例数据 · 上海" />
        <RoleRow src="/assets/role-dev.png" title="数据开发工程师" meta="示例云 · 北京" />
        <div className="rule" />
        <div className="fx ac g8 cp m menu-add">
          <PlusIcon />
          新建岗位卡
        </div>
      </div>
    </Frame>
  );
}

function CellJ10() {
  return (
    <Frame
      id="J10"
      title="步骤部分失败 · 进度 0%"
      sub="prep.step_failed · 拆解 ok、匹配失败：保留拆解，只重试失败步；① 未完成，进度 0%"
    >
      <div className="fx ac g8">
        <span className="m">备战五步</span>
        <span className="ml num c3">0%</span>
      </div>
      <div className="bar">
        <i />
      </div>
      <div className="cite f12 pad">
        <MarkIcon stroke="var(--green)" />
        1a 岗位拆解 · 已生成
      </div>
      <div className="fc g8 fail-box">
        <span className="m">1c 简历匹配度</span>
        <span className="err-t" data-copy-key="prep.step_failed">
          <WarnIcon />
          {t('prep.step_failed')}
        </span>
      </div>
      <StateBtn className="btn pri">重试此步</StateBtn>
    </Frame>
  );
}

function CellJ11() {
  return (
    <Frame
      id="J11"
      title="简历附件（开关默认开启）"
      sub="prep.upload_hint · resume_upload_enabled 默认 true；上传后先自动去除个人信息，无同意弹窗"
    >
      <div className="fld">
        <label>简历附件 · 可选</label>
        <div className="inp c3">
          <PlusIcon />
          上传简历（pdf / md / txt）
        </div>
        <span className="f12 c3" data-copy-key="prep.upload_hint">
          {t('prep.upload_hint')}
        </span>
      </div>
      <span className="tag t-bl">
        <FileIcon />
        简历_示例.pdf · 已去除个人信息
      </span>
    </Frame>
  );
}

function CellJ14() {
  return (
    <Frame
      id="J14"
      title="简历脱敏失败（v2.4 定稿）"
      sub="prep.resume_redact_failed · 失败态，不放小己；原文件已删，岗位卡照常保存，本次按无简历分析并照常计 1 次；之后重传有一次免费重新生成（J19b）"
    >
      <div className="cite box">
        <WarnIcon size={16} stroke="var(--pink-deep)" />
        <span className="f1" data-copy-key="prep.resume_redact_failed">
          {t('prep.resume_redact_failed')}
        </span>
      </div>
      <div className="fx">
        <span className="tag t-or" data-copy-key="prep.match_no_resume">
          {t('prep.match_no_resume')}
        </span>
      </div>
      <span className="btn pri">重新上传</span>
    </Frame>
  );
}

function CellJ15() {
  return (
    <Frame
      id="J15"
      title="岗位卡达上限"
      sub="prep.job_cards_full · job_cards_max=50 · 新建按钮置灰"
    >
      <StateBtn className="btn dis" disabled>
        新建岗位卡
      </StateBtn>
      <span className="err-t" data-copy-key="prep.job_cards_full">
        <WarnIcon />
        {t('prep.job_cards_full')}
      </span>
    </Frame>
  );
}

function CellJ16a() {
  return (
    <Frame
      id="J16a"
      title="重试达上限 · 单卡"
      sub="prep.retry_limit_card · 429 RETRY_LIMIT scope=card"
    >
      <StateBtn className="btn dis" disabled>
        重试此步 · 3/3
      </StateBtn>
      <span className="err-t" data-copy-key="prep.retry_limit_card">
        <WarnIcon />
        {t('prep.retry_limit_card')}
      </span>
      <StateBtn className="btn">重新生成</StateBtn>
    </Frame>
  );
}

function CellJ16b() {
  return (
    <Frame id="J16b" title="重试达上限 · 用户" sub="prep.retry_limit_user · scope=user">
      <StateBtn className="btn dis" disabled>
        重试此步 · 10/10
      </StateBtn>
      <span className="err-t" data-copy-key="prep.retry_limit_user">
        <WarnIcon />
        {t('prep.retry_limit_user')}
      </span>
      <span className="f12 c3">10 读配置 job_step_retry_user_daily</span>
      <StateBtn className="btn">重新生成</StateBtn>
    </Frame>
  );
}

function CellJ17() {
  return (
    <Frame id="J17" title="简历脱敏中" sub="prep.resume_pending · redact_status=pending，不放小己">
      <div className="fx ac g8">
        <LoadingBeads />
        <span className="f12 c2" data-copy-key="prep.resume_pending">
          {t('prep.resume_pending')}
        </span>
      </div>
    </Frame>
  );
}

function CellJ13() {
  const text = t('prep.cross_border');
  const mark = '[了解更多]';
  const at = text.indexOf(mark);
  const body = at < 0 ? text : text.slice(0, at);
  return (
    <Frame
      id="J13"
      title="编辑岗位卡 · 个人信息提示"
      sub="编辑 JD / 自述时同样显示 prep.cross_border"
    >
      <div className="fx ac g8">
        <span className="m">编辑岗位卡</span>
        <span className="ml c3">✕</span>
      </div>
      <div className="fld">
        <label>JD</label>
        <div className="ta">负责离线/实时数仓建设……（示例）</div>
      </div>
      <div className="cite f12 c2 pad as" data-copy-key="prep.cross_border">
        <InfoIcon />
        <span className="f1">
          {body}
          {at >= 0 ? <span className="clip-ch">[</span> : null}
        </span>
        {at >= 0 ? (
          <span className="cp m nowrap">
            了解更多<span className="clip-ch">]</span>
          </span>
        ) : null}
      </div>
      <div className="fx ac g8">
        <span className="f12 m cd">删除岗位卡</span>
        <span className="ml btn pri">保存</span>
      </div>
    </Frame>
  );
}

function CellJ18() {
  return (
    <Frame
      id="J18"
      title="删除岗位卡 · 二次确认"
      sub="prep.delete_card_confirm · 入口：岗位卡「删除」、编辑弹窗「删除岗位卡」；危险样式；删除后不可恢复"
    >
      <div className="modal">
        <div className="fx ac g8">
          <WarnIcon size={16} stroke="var(--pink-deep)" />
          <span className="m">删除「大数据开发工程师」岗位卡？</span>
        </div>
        <div className="f12 c2" data-copy-key="prep.delete_card_confirm">
          {t('prep.delete_card_confirm')}
        </div>
        <div className="fx g8">
          <span className="ml btn gh">取消</span>
          <span className="btn warn">确认删除</span>
        </div>
      </div>
    </Frame>
  );
}

function CellJ19a() {
  return (
    <Frame id="J19a" title="简历重传 · 普通" sub="prep.resume_updated">
      <div className="cite box">
        <InfoIcon />
        <span className="f1" data-copy-key="prep.resume_updated">
          {t('prep.resume_updated')}
        </span>
      </div>
      <div className="fx ac g8">
        <span className="btn pri">重新生成</span>
      </div>
    </Frame>
  );
}

function CellJ19b() {
  return (
    <Frame
      id="J19b"
      title="简历重传 · 从 J14 进入"
      sub="prep.resume_updated_free · 每张卡限一次，用过后按 J19a 计次"
    >
      <div className="cite box">
        <InfoIcon />
        <span className="f1" data-copy-key="prep.resume_updated_free">
          {t('prep.resume_updated_free')}
        </span>
      </div>
      <div className="fx ac g8">
        <span className="btn pri">重新生成</span>
      </div>
    </Frame>
  );
}

function CellJ20() {
  return (
    <Frame
      id="J20"
      title="删除后"
      sub={
        <>
          {'prep.card_deleted · toast「'}
          <span data-copy-key="prep.card_deleted">{t('prep.card_deleted')}</span>
          {'」→ 切到下一张卡；没有卡了进 S30；删卡释放 job_cards_max 名额'}
        </>
      }
    >
      <div className="fx ac g8 toast">
        <MarkIcon stroke="currentColor" />
        <span data-copy-key="prep.card_deleted">{t('prep.card_deleted')}</span>
      </div>
      <div className="fx ac g8 f12 c2">→切到下一张：数据仓库工程师</div>
      <div className="f12 c3">没有其他卡时 → 进入 S30「还没有岗位卡」</div>
    </Frame>
  );
}

function CellJ21() {
  return (
    <Frame
      id="J21"
      title="简历解析失败或超时"
      sub="prep.resume_parse_failed · 无小己 · 失败态；与 J14 区别：J14 是读出来了但个人信息没去干净（脱敏失败/超时），J21 是文件本身读不出（解析失败/超时）"
    >
      <div className="cite box">
        <WarnIcon size={16} stroke="var(--pink-deep)" />
        <span className="f1" data-copy-key="prep.resume_parse_failed">
          {t('prep.resume_parse_failed')}
        </span>
      </div>
      <span className="btn pri">重新上传</span>
    </Frame>
  );
}

function CellJ22() {
  return (
    <Frame id="J22" title="删除简历确认" sub="prep.resume_delete_confirm· 危险样式">
      <div className="modal">
        <div className="fx ac g8">
          <WarnIcon size={16} stroke="var(--pink-deep)" />
          <span className="m">删除这份简历？</span>
        </div>
        <div className="f12 c2" data-copy-key="prep.resume_delete_confirm">
          {t('prep.resume_delete_confirm')}
        </div>
        <div className="fx g8">
          <span className="ml btn gh">取消</span>
          <span className="btn warn">确认删除</span>
        </div>
      </div>
    </Frame>
  );
}

function CellJ23() {
  return (
    <Frame
      id="J23"
      title="跨天不可重试"
      sub="prep.retry_expired · 对应 409 RETRY_EXPIRED，AC-09-52 · 受理当天过北京时间 24 点，本轮不能再重试，只能整卡重新生成"
    >
      <span className="err-t" data-copy-key="prep.retry_expired">
        <WarnIcon />
        <span>{t('prep.retry_expired')}</span>
      </span>
      <span className="btn pri">重新生成</span>
    </Frame>
  );
}

function CellJ24() {
  return (
    <Frame
      id="J24"
      title="生成中重复操作 · toast"
      sub="prep.task_in_progress · 对应 409 TASK_IN_PROGRESS，AC-09-51 · 无小己"
    >
      <div className="fx ac g8 f12 toast sq">
        <InfoIcon />
        <span className="f1" data-copy-key="prep.task_in_progress">
          {t('prep.task_in_progress')}
        </span>
      </div>
      <div className="fx ac g8">
        <StateBtn className="btn dis" disabled>
          重试此步
        </StateBtn>
        <StateBtn className="btn dis" disabled>
          重新生成
        </StateBtn>
        <span className="f12 c3">生成中 · 按钮禁用</span>
      </div>
    </Frame>
  );
}

function CellJ25() {
  return (
    <Frame
      id="J25"
      title="重新生成确认"
      sub="prep.regenerate_confirm · 卡片 partial（awaiting_retry）时点重新生成；对应 AC-09-53；超过上限时显示现有的配额已满提示，旧预留保留"
    >
      <div className="modal">
        <div className="fx ac g8">
          <InfoIcon />
          <span className="m">重新生成这张卡？</span>
        </div>
        <div className="f12 c2" data-copy-key="prep.regenerate_confirm">
          {t('prep.regenerate_confirm')}
        </div>
        <div className="fx g8">
          <StateBtn className="ml btn gh">取消</StateBtn>
          {/* 可见文案按 design-v7 为「确认重新生成」；用例按可访问名称「确认」查询。 */}
          <StateBtn className="btn pri" label="确认">确认重新生成</StateBtn>
        </div>
      </div>
      <span className="f12 c3">确认后如果今天的岗位解析已满（429 QUOTA_EXCEEDED，AC-09-53b）：</span>
      <span className="err-t">
        <WarnIcon />
        <span>{t('quota.exhausted', { 功能: '岗位解析' })}</span>
      </span>
      <span className="f12 c3">quota.exhausted · toast，旧预留保留，卡片仍停在 partial</span>
    </Frame>
  );
}

/** J2 变体：上传关闭时不引导上传。从 prep.match_guide 去掉「上传简历、」，不新造句子。 */
function guideWithoutUpload() {
  return t('prep.match_guide').replace('上传简历、', '');
}

function CellJ26() {
  return (
    <Frame
      id="J26"
      title="简历上传关闭"
      sub="prep.resume_upload_disabled· resume_upload_enabled=false · 403 RESUME_UPLOAD_DISABLED · 已有卡的简历副本照常用（AC-09-37/48）"
    >
      <div className="fld">
        <label>简历附件</label>
        <div className="inp c3 flat" data-copy-key="prep.resume_upload_disabled">
          {t('prep.resume_upload_disabled')}
        </div>
      </div>
      <span className="f12 c3">新建弹窗：不显示上传按钮，只留这行小字</span>
      <div className="fx ac g8">
        <span className="tag t-or" data-copy-key="prep.match_no_resume">
          {t('prep.match_no_resume')}
        </span>
        <span className="f12 c3">
          {'J1 变体：不放「'}
          <span data-copy-key="prep.upload_resume_cta">{t('prep.upload_resume_cta')}</span>
          {'」'}
        </span>
      </div>
      <div className="cite f12 pad">{guideWithoutUpload()}</div>
      <span className="f12 c3">J2 变体：去掉「上传简历」；直调接口时 toast 同第一行</span>
    </Frame>
  );
}

function CellS36() {
  return (
    <Frame id="S36" title="当日次数用完" sub="quota.exhausted · 沿用 S36 灰按钮">
      <StateBtn className="btn dis" disabled>
        生成岗位解析 · 今日 0/10
      </StateBtn>
      <span className="f12 c3" data-copy-key="quota.exhausted">
        {t('quota.exhausted', { 功能: '岗位解析' })}
      </span>
    </Frame>
  );
}

const RICH: Partial<Record<PrepCellId, () => ReactNode>> = {
  S30: CellS30,
  J1: CellJ1,
  J12: CellJ12,
  J2: CellJ2,
  J3: CellJ3,
  J4: CellJ4,
  J5: CellJ5,
  J6: CellJ6,
  J7: CellJ7,
  J8: CellJ8,
  J9: CellJ9,
  J10: CellJ10,
  J11: CellJ11,
  J14: CellJ14,
  J15: CellJ15,
  J16a: CellJ16a,
  J16b: CellJ16b,
  J17: CellJ17,
  J13: CellJ13,
  J18: CellJ18,
  J19a: CellJ19a,
  J19b: CellJ19b,
  J20: CellJ20,
  J21: CellJ21,
  J22: CellJ22,
  J23: CellJ23,
  J24: CellJ24,
  J25: CellJ25,
  J26: CellJ26,
  S36: CellS36,
};

/** 状态板一格。活页面用同一套文案 key，不在这里放业务请求。 */
export function PrepStateCell({ id }: { id: PrepCellId }) {
  const Rich = RICH[id];
  if (Rich) return <Rich />;
  const spec = SPEC[id];
  return (
    <section data-cell={id} data-testid="prep-cell" className="st clip" style={PLACEMENT[id]}>
      <p className="mb-1 text-xs text-fg-3">{id}</p>
      {spec.pose === 'mini' && <XiaojiMini />}
      {spec.pose !== 'mini' && spec.pose !== 'none' && <XiaojiPose pose={spec.pose} size={96} />}
      {spec.copies.map((key) => (
        <p key={key} data-copy-key={key}>
          {id === 'J17' && (
            <span
              aria-hidden
              className="mr-2 inline-block h-2 w-2 animate-pulse rounded-pill bg-primary"
            />
          )}
          {copyText(key)}
        </p>
      ))}
      {spec.notes?.map((n) => (
        <span key={n} className="mr-2 text-fg-2">
          {n}
        </span>
      ))}
    </section>
  );
}

export function PrepStateBoard() {
  return (
    <div className="prep-states-fit">
      <div className="prep-states">
        {PREP_CELL_IDS.map((id) => (
          <PrepStateCell key={id} id={id} />
        ))}
      </div>
    </div>
  );
}
