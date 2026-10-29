/** design-v7 prep-states region table (C13b). Ends are exclusive: x+336 and the row bottom. */

export const WHOLE_PAGE_MAX_DIFF = 0.01;
export const REGION_POS_SIZE_TOL_PX = 1;
export const REGION_MAX_DIFF = 0.005;
export const INCLUDE_AA = false;
export const LAYOUT_TOL_PX = 2;
export const ILLUSTRATION_SIZE_TOL_PX = 2;

export const FRAME = { width: 1440, height: 2860 } as const;
export const COL_X = [24, 376, 728, 1080] as const;
export const COL_WIDTH = 336;

/** PIL card bounds on the baseline, ±3px, shadow included. */
export const ROW_Y = [
  [75, 316],
  [338, 579],
  [601, 1004],
  [1026, 1413],
  [1435, 1757],
  [1779, 2014],
  [2036, 2443],
  [2465, 2833],
] as const;

/** J4 / J17 三颗加载珠的组件盒。不用固定坐标。 */
export const LOADING_DOTS_SELECTOR = '[data-loading-dots]';

export const MASK_SELECTORS = [
  '.animate-pulse',
  '[data-dynamic]',
  '[role="status"]',
  LOADING_DOTS_SELECTOR,
] as const;

/** Mascot and illustration pixels are masked. Asset id + size are checked instead. */
export const ILLUSTRATION_SELECTOR = 'img[data-pose], img[data-role], img[src*="/assets/"]';

export const J14_EXCLUSION = 'J14 stale v2.4 copy; copy per PRD v2.7.5 / openapi 2.2.1';

export const BASELINE_SHA256 = 'abf57c1926fcf61fa50a441b22c9bb3058dccc4bcb2abd5731c12b3494f4aeb7';

const GRID = [
  [
    ['S30', '还没有岗位卡'],
    ['J1', '无简历（P0）'],
    ['J12', '有简历 · 低置信度（P0）'],
    ['J2', '简历 / 知识库 / 自述都没有 · 匹配度（P0）'],
  ],
  [
    ['J3', '简历 / 知识库 / 自述都没有 · 押题（P1）'],
    ['J4', '生成中'],
    ['J5', '生成失败'],
    ['J6', 'JD 过短 / 自述超长'],
  ],
  [
    ['J7', '匹配度 ≥80 · happy（P0）'],
    ['J8', '生成太频繁'],
    ['J9', '岗位卡切换器 · 展开'],
    ['J10', '步骤部分失败 · 进度 0%'],
  ],
  [
    ['J11', '简历附件（开关默认开启）'],
    ['J14', '简历脱敏失败（v2.4 定稿）'],
    ['J15', '岗位卡达上限'],
    ['J16a', '重试达上限 · 单卡'],
  ],
  [
    ['J16b', '重试达上限 · 用户'],
    ['J17', '简历脱敏中'],
    ['J13', '编辑岗位卡 · 个人信息提示'],
    ['J18', '删除岗位卡 · 二次确认'],
  ],
  [
    ['J19a', '简历重传 · 普通'],
    ['J19b', '简历重传 · 从 J14 进入'],
    ['J20', '删除后'],
    ['J21', '简历解析失败或超时'],
  ],
  [
    ['J22', '删除简历确认'],
    ['J23', '跨天不可重试'],
    ['J24', '生成中重复操作 · toast'],
    ['J25', '重新生成确认'],
  ],
  [
    ['J26', '简历上传关闭'],
    ['S36', '当日次数用完'],
  ],
] as const;

export type CellId = (typeof GRID)[number][number][0];

export type PrepStateCell = {
  id: CellId;
  state: string;
  row: number;
  col: number;
  x: number;
  y: number;
  width: number;
  height: number;
  excluded?: string;
};

export type IllustrationExpect = { assetId: string; width: number; height: number };

/** Sizes are the design-v7 width/height attributes. Not pixel-compared. Loading dots are CSS, not images. */
export const CELL_ILLUSTRATIONS: Partial<Record<CellId, readonly IllustrationExpect[]>> = {
  S30: [{ assetId: 'empty.png', width: 64, height: 64 }],
  J4: [{ assetId: 'xj-think.png', width: 64, height: 64 }],
  J7: [{ assetId: 'xj-happy.png', width: 64, height: 64 }],
  J9: [
    { assetId: 'role-bigdata.png', width: 24, height: 24 },
    { assetId: 'role-bigdata.png', width: 24, height: 24 },
    { assetId: 'role-dw.png', width: 24, height: 24 },
    { assetId: 'role-dev.png', width: 24, height: 24 },
  ],
};

/** Live DOM geometry. Tolerance is 0 CSS pixels. Selectors are inside [data-cell=id]. */
export const CELL_GEOMETRY_TOL_PX = 0;

export type CellGeometrySpec = {
  /** Border-box height. A CSS border is inside this when box-sizing is border-box. */
  height?: number;
  /** Computed border width on each side. */
  borderWidth?: number;
  /** Computed border-top color matches --primary. */
  borderColor?: 'primary';
  /**
   * --primary ring drawn with box-shadow spread (design --ring-focus).
   * It sits outside the border box, so it does not increase height.
   */
  ringWidth?: number;
  /** Border-box bottom of this element to the border-box top of selector. */
  gapBelow?: { selector: string; px: number };
};

/**
 * T44-01 owns J9 and J10. T44-02 appends J11 and J24.
 * J9's distance to .menu is 16px: the column's 8px gap plus the design's 8px margin-top.
 * J10's 1a row is 34px (8 + 18 + 8). 40px would push the pink card down.
 * J11's upload field is 48px. The inner shadow is --emboss-pressed; the token value stays.
 * J24's toast is 52px (8 + 18 + 18 + 8). A 20px line-height would make it 56px.
 */
export const CELL_GEOMETRY: Partial<Record<CellId, Record<string, CellGeometrySpec>>> = {
  J9: {
    '.switcher': {
      height: 56,
      borderWidth: 0,
      ringWidth: 2,
      gapBelow: { selector: '.menu', px: 16 },
    },
  },
  J10: {
    '.cite.pad': {
      height: 34,
      borderWidth: 0,
      gapBelow: { selector: '.fail-box', px: 8 },
    },
  },
  J11: {
    '.inp': {
      height: 48,
      borderWidth: 0,
    },
  },
  J24: {
    '.f12.c2': {
      gapBelow: { selector: '.toast.sq', px: 8 },
    },
    '.toast.sq': {
      height: 52,
      borderWidth: 0,
      gapBelow: { selector: '.toast.sq ~ .fx', px: 8 },
    },
  },
};

export const PREP_STATE_CELLS: PrepStateCell[] = GRID.flatMap((row, ri) => {
  const [y0, y1] = ROW_Y[ri] ?? [0, 0];
  return row.map(([id, state], ci) => ({
    id,
    state,
    row: ri + 1,
    col: ci + 1,
    x: COL_X[ci] ?? 0,
    y: y0,
    width: COL_WIDTH,
    height: y1 - y0,
    ...(id === 'J14' ? { excluded: J14_EXCLUSION } : {}),
  }));
});
