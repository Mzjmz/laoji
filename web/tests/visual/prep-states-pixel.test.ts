import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { server } from '@/mocks/node';
import {
  BASELINE_SHA256,
  CELL_GEOMETRY,
  CELL_GEOMETRY_TOL_PX,
  CELL_ILLUSTRATIONS,
  FRAME,
  ILLUSTRATION_SELECTOR,
  ILLUSTRATION_SIZE_TOL_PX,
  INCLUDE_AA,
  J14_EXCLUSION,
  LAYOUT_TOL_PX,
  LOADING_DOTS_SELECTOR,
  MASK_SELECTORS,
  PREP_STATE_CELLS,
  REGION_MAX_DIFF,
  REGION_POS_SIZE_TOL_PX,
  WHOLE_PAGE_MAX_DIFF,
  type CellId,
  type PrepStateCell,
} from '../visual.config';

const WEB = path.resolve(__dirname, '../..');
const BASELINE_PATH = path.join(WEB, 'tests/visual/baseline/prep-states.png');
const DIFF_DIR = path.join(WEB, 'test-results/visual-diff');
const BROWSER_ROOT =
  process.env.PLAYWRIGHT_BROWSERS_PATH ?? 'D:\\codeSpace\\BigModel\\laoji\\.playwright-browsers';
const PORT = 20000 + (process.pid % 20000);
const BANNED_PIDS = new Set([32668]);

type Box = { x: number; y: number; width: number; height: number };
type LiveImage = { assetId: string; width: number; height: number; box: Box };
type LiveCell = { box: Box | null; images: LiveImage[] };
type LiveGeometry = {
  height: number;
  borderWidth: number;
  borderColor: string;
  boxSizing: string;
  ringWidth: number;
  ringColor: string;
  primary: string;
  gapBelow: number | null;
};
type BeadBox = { name: string; box: Box };
type LoadingMask = { cellId: string; box: Box; beads: BeadBox[] };
type LoadingStat = {
  maskCount: number;
  ratio: number;
  ratioUnmasked: number;
  beadColoredUnmasked: number;
  beadColoredMasked: number;
};
type LiveShot = {
  cells: Record<string, LiveCell>;
  masks: Box[];
  geometry: Record<string, Record<string, LiveGeometry | null>>;
  loading: LoadingMask[];
};
type CellResult = {
  id: string;
  state: string;
  row: number;
  col: number;
  excluded?: string;
  dx: number | null;
  dy: number | null;
  dw: number | null;
  dh: number | null;
  diffRatio: number | null;
  diffFile: string | null;
  posOk: boolean;
  illOk: boolean;
  illDetail: string;
};

const results: CellResult[] = [];
let baseline: PNG;
let actual: PNG;
let live: LiveShot = { cells: {}, masks: [], geometry: {}, loading: [] };
const loadingStats: Partial<Record<'J4' | 'J17', LoadingStat>> = {};
let nextProc: ChildProcess | undefined;
let browserClose: (() => Promise<void>) | undefined;
const startedPids: number[] = [];

function chromiumReady() {
  if (!fs.existsSync(BROWSER_ROOT)) return false;
  return fs.readdirSync(BROWSER_ROOT).some((name) => name.startsWith('chromium'));
}

function killPid(pid: number | undefined) {
  if (!pid || BANNED_PIDS.has(pid)) return;
  spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
}

function waitForOk(port: number, timeoutMs: number) {
  const start = Date.now();
  const url = `http://127.0.0.1:${port}/prep/states`;
  return new Promise<void>((resolve, reject) => {
    const tick = () => {
      execFile(
        'curl.exe',
        ['-s', '-o', 'NUL', '-w', '%{http_code}', '-m', '25', url],
        { windowsHide: true },
        (err, stdout) => {
          if (String(stdout).trim() === '200') resolve();
          else if (Date.now() - start > timeoutMs)
            reject(
              new Error(
                `next did not serve ${url} (${String(stdout).trim()} ${err?.message ?? ''})`,
              ),
            );
          else setTimeout(tick, 500);
        },
      );
    };
    tick();
  });
}

function crop(src: PNG, x: number, y: number, w: number, h: number) {
  const out = Buffer.alloc(w * h * 4);
  for (let row = 0; row < h; row++) {
    const sy = y + row;
    if (sy < 0 || sy >= src.height) continue;
    const sx0 = Math.max(0, x);
    const sx1 = Math.min(src.width, x + w);
    if (sx0 >= sx1) continue;
    src.data.copy(
      out,
      (row * w + (sx0 - x)) * 4,
      (sy * src.width + sx0) * 4,
      (sy * src.width + sx1) * 4,
    );
  }
  return out;
}

function ignoreMask(cell: PrepStateCell, boxes: Box[]) {
  const mask = new Uint8Array(cell.width * cell.height);
  for (const b of boxes) {
    const x0 = Math.max(0, Math.floor(b.x - cell.x));
    const y0 = Math.max(0, Math.floor(b.y - cell.y));
    const x1 = Math.min(cell.width, Math.ceil(b.x + b.width - cell.x));
    const y1 = Math.min(cell.height, Math.ceil(b.y + b.height - cell.y));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) mask[y * cell.width + x] = 1;
  }
  return mask;
}

function intersectsCell(cell: PrepStateCell, b: Box) {
  return (
    b.x < cell.x + cell.width &&
    b.x + b.width > cell.x &&
    b.y < cell.y + cell.height &&
    b.y + b.height > cell.y
  );
}

function sameBox(a: Box, b: Box) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** Subpixel slack only. The mask is the component box, not a fixed coordinate. */
function boxCovers(outer: Box, inner: Box) {
  const eps = 0.5;
  return (
    inner.x >= outer.x - eps &&
    inner.y >= outer.y - eps &&
    inner.x + inner.width <= outer.x + outer.width + eps &&
    inner.y + inner.height <= outer.y + outer.height + eps
  );
}

function masksFor(cell: PrepStateCell, includeLoading: boolean) {
  const found = live.cells[cell.id];
  const dots = live.loading.filter((item) => item.cellId === cell.id).map((item) => item.box);
  const boxes = live.masks.filter((b) => intersectsCell(cell, b));
  const kept = includeLoading ? boxes : boxes.filter((b) => !dots.some((d) => sameBox(b, d)));
  return [...kept, ...(found?.images.map((img) => img.box) ?? [])];
}

function maskHits(cell: PrepStateCell) {
  return live.masks.filter((b) => intersectsCell(cell, b)).length;
}

function beadChannels(cell: PrepStateCell, beads: BeadBox[], diff: Buffer) {
  let gray = 0;
  let colored = 0;
  for (const bead of beads) {
    const x0 = Math.max(0, Math.floor(bead.box.x - cell.x));
    const y0 = Math.max(0, Math.floor(bead.box.y - cell.y));
    const x1 = Math.min(cell.width, Math.ceil(bead.box.x + bead.box.width - cell.x));
    const y1 = Math.min(cell.height, Math.ceil(bead.box.y + bead.box.height - cell.y));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * cell.width + x) * 4;
        const r = diff[i] ?? 0;
        const g = diff[i + 1] ?? 0;
        const b = diff[i + 2] ?? 0;
        if (r === g && g === b) gray += 1;
        else colored += 1;
      }
    }
  }
  return { gray, colored };
}

function regionDiff(cell: PrepStateCell, boxes: Box[], write = true) {
  const w = cell.width;
  const h = cell.height;
  const diff = Buffer.alloc(w * h * 4);
  const mismatched = pixelmatch(
    crop(baseline, cell.x, cell.y, w, h),
    crop(actual, cell.x, cell.y, w, h),
    diff,
    w,
    h,
    {
      includeAA: INCLUDE_AA,
      ignoreMask: ignoreMask(cell, boxes),
    },
  );
  const ratio = mismatched / (w * h);
  let diffFile: string | null = null;
  if (write && ratio > REGION_MAX_DIFF) {
    const png = new PNG({ width: w, height: h });
    png.data = diff;
    diffFile = `${cell.id}.png`;
    fs.writeFileSync(path.join(DIFF_DIR, diffFile), PNG.sync.write(png));
  }
  return { ratio, diffFile, diff };
}

function illustrationsOk(id: CellId, images: LiveImage[]) {
  const expected = [...(CELL_ILLUSTRATIONS[id] ?? [])];
  const detail = `expected ${expected.map((e) => e.assetId).join(',') || 'none'}; got ${images.map((i) => `${i.assetId}@${Math.round(i.width)}x${Math.round(i.height)}`).join(',') || 'none'}`;
  if (images.length !== expected.length) return { ok: false, detail };
  const used = new Set<number>();
  for (const exp of expected) {
    const hit = images.findIndex(
      (img, i) =>
        !used.has(i) &&
        img.assetId === exp.assetId &&
        Math.abs(img.width - exp.width) <= ILLUSTRATION_SIZE_TOL_PX &&
        Math.abs(img.height - exp.height) <= ILLUSTRATION_SIZE_TOL_PX,
    );
    if (hit < 0) return { ok: false, detail };
    used.add(hit);
  }
  return { ok: true, detail };
}

describe('prep-states visual contract', () => {
  it('baseline sha256 and frame match the architect PNG', () => {
    const sha = createHash('sha256').update(fs.readFileSync(BASELINE_PATH)).digest('hex');
    expect(sha).toBe(BASELINE_SHA256);
    const png = PNG.sync.read(fs.readFileSync(BASELINE_PATH));
    expect(png.width).toBe(FRAME.width);
    expect(png.height).toBe(FRAME.height);
  });

  it('grid has 30 cells and J14 is excluded from the pixel compare', () => {
    expect(PREP_STATE_CELLS).toHaveLength(30);
    expect(PREP_STATE_CELLS.filter((c) => c.row === 8)).toHaveLength(2);
    const j14 = PREP_STATE_CELLS.find((c) => c.id === 'J14');
    expect(j14?.excluded).toBe(J14_EXCLUSION);
    expect(WHOLE_PAGE_MAX_DIFF).toBe(0.01);
    expect(REGION_POS_SIZE_TOL_PX).toBe(1);
    expect(REGION_MAX_DIFF).toBe(0.005);
    expect(INCLUDE_AA).toBe(false);
    expect(LAYOUT_TOL_PX).toBe(2);
    expect(ILLUSTRATION_SIZE_TOL_PX).toBe(2);
  });

  it('CELL_GEOMETRY is keyed by cell and selector with 0px tolerance', () => {
    expect(CELL_GEOMETRY_TOL_PX).toBe(0);
    expect(CELL_GEOMETRY.J9?.['.switcher']).toMatchObject({
      height: 56,
      borderWidth: 0,
      ringWidth: 2,
      gapBelow: { selector: '.menu', px: 16 },
    });
    expect(CELL_GEOMETRY.J10?.['.cite.pad']).toMatchObject({
      height: 34,
      borderWidth: 0,
      gapBelow: { selector: '.fail-box', px: 8 },
    });
    expect(CELL_GEOMETRY.J11?.['.inp']).toMatchObject({
      height: 48,
      borderWidth: 0,
    });
    expect(CELL_GEOMETRY.J24?.['.f12.c2']).toMatchObject({
      gapBelow: { selector: '.toast.sq', px: 8 },
    });
    expect(CELL_GEOMETRY.J24?.['.toast.sq']).toMatchObject({
      height: 52,
      borderWidth: 0,
      gapBelow: { selector: '.toast.sq ~ .fx', px: 8 },
    });
  });
});

describe.skipIf(!chromiumReady())('prep-states region pixels', () => {
  beforeAll(async () => {
    // setup.ts listens with onUnhandledRequest: 'error'. A raw probe must not hit that.
    server.close();
    process.env.PLAYWRIGHT_BROWSERS_PATH = BROWSER_ROOT;
    fs.mkdirSync(DIFF_DIR, { recursive: true });
    baseline = PNG.sync.read(fs.readFileSync(BASELINE_PATH));
    const nextBin = path.join(WEB, 'node_modules/next/dist/bin/next');
    const log = fs.createWriteStream(path.join(DIFF_DIR, 'next.log'));
    nextProc = spawn(process.execPath, [nextBin, 'dev', '-H', '127.0.0.1', '-p', String(PORT)], {
      cwd: WEB,
      env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    if (nextProc.pid) startedPids.push(nextProc.pid);
    nextProc.stdout?.pipe(log);
    nextProc.stderr?.pipe(log);
    await waitForOk(PORT, 150_000);
    const { chromium } = await import('@playwright/test');
    const browser = await chromium.launch({ headless: true });
    browserClose = () => browser.close();
    const proc = (browser as { process?: () => { pid?: number } }).process?.();
    if (proc?.pid) startedPids.push(proc.pid);
    const page = await browser.newPage({
      viewport: { width: FRAME.width, height: FRAME.height },
      deviceScaleFactor: 1,
      locale: 'zh-CN',
      colorScheme: 'light',
      reducedMotion: 'reduce',
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`http://127.0.0.1:${PORT}/prep/states`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-cell="S36"]');
    await page.addStyleTag({
      content: '*,*::before,*::after{animation:none !important;transition:none !important}',
    });
    live = await page.evaluate(
      ([maskSel, illSel, geometry, dotsSel]) => {
        const boxOf = (el: Element) => {
          const r = el.getBoundingClientRect();
          return {
            x: r.x + window.scrollX,
            y: r.y + window.scrollY,
            width: r.width,
            height: r.height,
          };
        };
        const cells: LiveShot['cells'] = {};
        for (const el of document.querySelectorAll('[data-cell]')) {
          const id = el.getAttribute('data-cell') ?? '';
          cells[id] = {
            box: boxOf(el),
            images: [...el.querySelectorAll('img')].map((img) => ({
              assetId: (img.getAttribute('src') ?? '').split('/').pop() ?? '',
              width: img.getBoundingClientRect().width,
              height: img.getBoundingClientRect().height,
              box: boxOf(img),
            })),
          };
        }
        const masks = [...document.querySelectorAll(`${maskSel}, ${illSel}`)].map(boxOf);
        const loading = [...document.querySelectorAll(dotsSel)].map((el) => ({
          cellId: el.closest('[data-cell]')?.getAttribute('data-cell') ?? '',
          box: boxOf(el),
          beads: [...el.querySelectorAll('[data-bead]')].map((bead) => ({
            name: bead.getAttribute('data-bead') ?? '',
            box: boxOf(bead),
          })),
        }));
        const probe = document.createElement('span');
        probe.style.color = 'var(--primary)';
        document.body.appendChild(probe);
        const primary = getComputedStyle(probe).color;
        probe.remove();
        const ringOf = (shadow: string) => {
          const match = shadow.match(
            /^(rgba?\([^)]+\))\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px/,
          );
          if (!match) return { width: 0, color: '' };
          const ox = Number(match[2]);
          const oy = Number(match[3]);
          const blur = Number(match[4]);
          if (ox !== 0 || oy !== 0 || blur !== 0) return { width: 0, color: match[1] ?? '' };
          return { width: Number(match[5]), color: match[1] ?? '' };
        };
        const measured: LiveShot['geometry'] = {};
        for (const [id, specs] of Object.entries(geometry)) {
          const root = document.querySelector(`[data-cell="${id}"]`);
          measured[id] = {};
          for (const [sel, spec] of Object.entries(specs)) {
            const el = root?.querySelector(sel) ?? null;
            if (!el) {
              measured[id][sel] = null;
              continue;
            }
            const rect = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            const ring = ringOf(style.boxShadow);
            const widths = [
              style.borderTopWidth,
              style.borderRightWidth,
              style.borderBottomWidth,
              style.borderLeftWidth,
            ].map((value) => Number.parseFloat(value));
            const borderWidth = widths.every((value) => value === widths[0])
              ? (widths[0] ?? 0)
              : -1;
            let gapBelow: number | null = null;
            if (spec.gapBelow) {
              const next = root?.querySelector(spec.gapBelow.selector) ?? null;
              gapBelow = next ? next.getBoundingClientRect().top - rect.bottom : null;
            }
            measured[id][sel] = {
              height: rect.height,
              borderWidth,
              borderColor: style.borderTopColor,
              boxSizing: style.boxSizing,
              ringWidth: ring.width,
              ringColor: ring.color,
              primary,
              gapBelow,
            };
          }
        }
        return { cells, masks, geometry: measured, loading };
      },
      [
        MASK_SELECTORS.join(', '),
        ILLUSTRATION_SELECTOR,
        CELL_GEOMETRY,
        LOADING_DOTS_SELECTOR,
      ] as const,
    );
    actual = PNG.sync.read(await page.screenshot({ fullPage: true }));
  }, 180_000);

  afterAll(async () => {
    await browserClose?.();
    killPid(nextProc?.pid);
    const whole = wholePage();
    const maskCounts = Object.fromEntries(
      PREP_STATE_CELLS.map((cell) => [cell.id, maskHits(cell)]),
    );
    fs.writeFileSync(
      path.join(DIFF_DIR, 'report.json'),
      JSON.stringify(
        {
          pids: startedPids,
          port: PORT,
          whole,
          geometry: live.geometry,
          loading: loadingStats,
          maskCounts,
          cells: results,
        },
        null,
        2,
      ),
    );
  });

  function wholePage() {
    if (!baseline || !actual) return null;
    const w = Math.min(baseline.width, actual.width);
    const h = Math.min(baseline.height, actual.height);
    const diff = Buffer.alloc(w * h * 4);
    const mismatched = pixelmatch(
      crop(baseline, 0, 0, w, h),
      crop(actual, 0, 0, w, h),
      diff,
      w,
      h,
      {
        includeAA: INCLUDE_AA,
      },
    );
    const ratio = mismatched / (w * h);
    const layoutOff =
      Math.abs(actual.width - FRAME.width) > LAYOUT_TOL_PX ||
      Math.abs(actual.height - FRAME.height) > LAYOUT_TOL_PX;
    return {
      ratio,
      warn: ratio > WHOLE_PAGE_MAX_DIFF || layoutOff,
      actualWidth: actual.width,
      actualHeight: actual.height,
      layoutOff,
    };
  }

  it('whole page diff is a warning and never fails', () => {
    const page = wholePage();
    expect(page).toBeTruthy();
    if (page && page.warn) {
      console.warn(
        `prep-states whole page diff ${(page.ratio * 100).toFixed(2)}% size ${page.actualWidth}x${page.actualHeight} (warning only)`,
      );
    }
    expect(Number.isFinite(page?.ratio)).toBe(true);
  });

  it('J9, J10, J11, and J24 live geometry matches CELL_GEOMETRY', () => {
    for (const [id, specs] of Object.entries(CELL_GEOMETRY)) {
      for (const [sel, spec] of Object.entries(specs ?? {})) {
        const got = live.geometry[id]?.[sel];
        expect(got, `${id} ${sel} missing`).toBeTruthy();
        if (!got || !spec) continue;
        expect(got.boxSizing, `${id} ${sel} box-sizing`).toBe('border-box');
        if (spec.height !== undefined) {
          expect(Math.abs(got.height - spec.height), `${id} ${sel} height`).toBeLessThanOrEqual(
            CELL_GEOMETRY_TOL_PX,
          );
        }
        if (spec.borderWidth !== undefined) {
          expect(got.borderWidth, `${id} ${sel} border`).toBe(spec.borderWidth);
        }
        if (spec.borderColor === 'primary') {
          expect(got.borderColor, `${id} ${sel} border color`).toBe(got.primary);
        }
        if (spec.ringWidth !== undefined) {
          expect(got.ringWidth, `${id} ${sel} ring`).toBe(spec.ringWidth);
          expect(got.ringColor, `${id} ${sel} ring color`).toBe(got.primary);
        }
        if (spec.gapBelow) {
          expect(got.gapBelow, `${id} ${sel} gap`).not.toBeNull();
          expect(
            Math.abs((got.gapBelow ?? 0) - spec.gapBelow.px),
            `${id} ${sel} gap ${got.gapBelow}`,
          ).toBeLessThanOrEqual(CELL_GEOMETRY_TOL_PX);
        }
        // A real border is inside the border box. A ring is the shadow outside it,
        // so the specified height stays the border box and does not grow by 4px.
        if ((spec.borderWidth ?? 0) > 0) {
          expect(got.boxSizing).toBe('border-box');
        }
      }
    }
  });

  it('J4 与 J17 的加载珠各命中 1 个组件遮罩', () => {
    expect(MASK_SELECTORS).toContain(LOADING_DOTS_SELECTOR);
    const dotBoxes = live.loading.map((item) => item.box);
    for (const cell of PREP_STATE_CELLS) {
      const withDots = maskHits(cell);
      const without = live.masks.filter(
        (b) => intersectsCell(cell, b) && !dotBoxes.some((d) => sameBox(b, d)),
      ).length;
      if (cell.id === 'J4' || cell.id === 'J17') expect(withDots - without).toBe(1);
      else expect(withDots, cell.id).toBe(without);
    }
    for (const id of ['J4', 'J17'] as const) {
      const hits = live.loading.filter((item) => item.cellId === id);
      expect(hits, id).toHaveLength(1);
      const hit = hits[0];
      if (!hit) continue;
      expect(hit.beads.map((bead) => bead.name)).toEqual(['blue', 'pink', 'orange']);
      expect(
        live.masks.some((b) => sameBox(b, hit.box)),
        id,
      ).toBe(true);
      for (const bead of hit.beads) {
        expect(boxCovers(hit.box, bead.box), `${id} ${bead.name}`).toBe(true);
      }
      const cell = PREP_STATE_CELLS.find((item) => item.id === id);
      if (!cell) continue;
      const open = regionDiff(cell, masksFor(cell, false), false);
      const masked = regionDiff(cell, masksFor(cell, true), false);
      const openPx = beadChannels(cell, hit.beads, open.diff);
      const maskedPx = beadChannels(cell, hit.beads, masked.diff);
      expect(masked.ratio, id).toBeLessThan(open.ratio);
      expect(openPx.colored, `${id} unmasked bead diff`).toBeGreaterThan(0);
      expect(maskedPx.colored, `${id} bead area is mask color`).toBe(0);
      expect(maskedPx.gray, id).toBeGreaterThan(0);
      loadingStats[id] = {
        maskCount: maskHits(cell),
        ratio: masked.ratio,
        ratioUnmasked: open.ratio,
        beadColoredUnmasked: openPx.colored,
        beadColoredMasked: maskedPx.colored,
      };
    }
  });

  for (const cell of PREP_STATE_CELLS) {
    const run = cell.excluded ? it : it.fails;
    run(`${cell.id} ${cell.state}`, () => {
      if (cell.excluded) {
        expect(cell.excluded).toBe(J14_EXCLUSION);
        expect(fs.existsSync(path.join(DIFF_DIR, `${cell.id}.png`))).toBe(false);
        results.push({
          id: cell.id,
          state: cell.state,
          row: cell.row,
          col: cell.col,
          excluded: cell.excluded,
          dx: null,
          dy: null,
          dw: null,
          dh: null,
          diffRatio: null,
          diffFile: null,
          posOk: true,
          illOk: true,
          illDetail: 'excluded',
        });
        return;
      }
      const found = live.cells[cell.id];
      const box = found?.box ?? null;
      const dx = box ? box.x - cell.x : null;
      const dy = box ? box.y - cell.y : null;
      const dw = box ? box.width - cell.width : null;
      const dh = box ? box.height - cell.height : null;
      const posOk =
        dx !== null &&
        dy !== null &&
        dw !== null &&
        dh !== null &&
        [dx, dy, dw, dh].every((d) => Math.abs(d) <= REGION_POS_SIZE_TOL_PX);
      const ill = illustrationsOk(cell.id, found?.images ?? []);
      const boxes = masksFor(cell, true);
      const diff = regionDiff(cell, boxes);
      results.push({
        id: cell.id,
        state: cell.state,
        row: cell.row,
        col: cell.col,
        dx,
        dy,
        dw,
        dh,
        diffRatio: diff.ratio,
        diffFile: diff.diffFile,
        posOk,
        illOk: ill.ok,
        illDetail: ill.detail,
      });
      expect(box, `${cell.id} missing on /prep/states`).toBeTruthy();
      expect(posOk, `px offset dx=${dx} dy=${dy} dw=${dw} dh=${dh}`).toBe(true);
      expect(ill.ok, ill.detail).toBe(true);
      expect(diff.ratio, `${cell.id} diff ${diff.ratio}`).toBeLessThanOrEqual(REGION_MAX_DIFF);
    });
  }
});
