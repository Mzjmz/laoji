import { describe, expect, it } from 'vitest';
import { COPY } from '@/lib/generated/error-map';
import {
  PPT_STALE_CELL,
  PPT_STALE_COPY_KEY,
  pptStepMarks,
  pptStepsReducer,
  pptStepsState,
  type PptScope,
  type PptStaleFlags,
  type PptStepsAction,
  type PptStepsState,
} from '@/lib/ppt/steps';

const scope: PptScope = {
  book_title: '虚构书稿',
  audience: '面试准备',
  pages: 8,
  focus_chapters: ['第1章', '第2章'],
};
const edited: PptScope = {
  book_title: '虚构书稿',
  audience: '读书笔记',
  pages: 6,
  focus_chapters: ['第2章'],
};
const outline = [
  { title: '开场', points: ['甲要点', '乙要点'] },
  { title: '方法', points: ['丙要点', '丁要点'] },
  { title: '收束', points: ['戊要点', '己要点'] },
];
const steps2to4: PptStaleFlags = { outline: true, template: true, generate: true };
const back: PptStepsAction = { type: 'back' };
const generated: PptStepsAction = { type: 'generated' };
const edit = (next: PptScope): PptStepsAction => ({ type: 'editScope', scope: next });

function at(partial: Partial<PptStepsState> = {}): PptStepsState {
  return pptStepsState({
    scopeConfirmed: true,
    scope,
    outline,
    templateId: 'ink_wash',
    templateSelected: true,
    ...partial,
  });
}

const done = at({ step: 'generate', status: 'succeeded', generated: true });

type Row = {
  ac: 'AC-12-2' | 'AC-12-3' | 'AC-12-8';
  name: string;
  start: PptStepsState;
  actions: PptStepsAction[];
  patch?: Partial<PptStepsState>;
  unchanged?: boolean;
};

function row(
  ac: Row['ac'],
  name: string,
  start: PptStepsState,
  actions: PptStepsAction[],
  patch?: Partial<PptStepsState>,
): Row {
  return patch
    ? { ac, name, start, actions, patch }
    : { ac, name, start, actions, unchanged: true };
}

const rows: Row[] = [
  row('AC-12-3', '大纲步返回，章节用途页数和大纲都还在', at({ step: 'outline' }), [back], {
    step: 'scope',
  }),
  row('AC-12-3', '模板步返回，大纲顺序和模板选择都还在', at({ step: 'template' }), [back], {
    step: 'outline',
  }),
  row('AC-12-3', '生成步返回模板，范围大纲模板和生成结果都还在', done, [back], {
    step: 'template',
  }),
  row('AC-12-3', '从生成步直接回到范围，四步数据都还在', done, [{ type: 'goto', step: 'scope' }], {
    step: 'scope',
  }),
  row('AC-12-2', '范围未确认不能进入第 2 步', at({ scopeConfirmed: false }), [
    { type: 'goto', step: 'outline' },
  ]),
  row(
    'AC-12-2',
    '确认范围后仍停在第 1 步，再进第 2 步时范围还在',
    pptStepsState(),
    [
      { type: 'confirmScope', scope },
      { type: 'goto', step: 'outline' },
    ],
    { step: 'outline', scopeConfirmed: true, scope },
  ),
  row('AC-12-3', '生成完成停在第 4 步，数据都在且没有 S22', at({ step: 'template' }), [generated], {
    step: 'generate',
    generated: true,
    status: 'succeeded',
  }),
  row('AC-12-8', '已生成后改范围，第 2–4 步为 S22，旧数据还在', done, [edit(edited)], {
    scope: edited,
    stale_flags: steps2to4,
  }),
  row(
    'AC-12-8',
    '回到第 1 步再改范围，当前是范围，第 2–4 步仍为 S22',
    done,
    [back, back, back, edit(edited)],
    { step: 'scope', scope: edited, stale_flags: steps2to4 },
  ),
  row('AC-12-8', '范围没变时不标 S22', done, [edit(scope)]),
  row(
    'AC-12-8',
    '只有大纲时改范围，只把第 2 步标为 S22',
    at({ step: 'outline', templateSelected: false, templateId: 'candy_purple' }),
    [edit(edited)],
    { scope: edited, stale_flags: { outline: true } },
  ),
  row(
    'AC-12-8',
    '未生成但已有大纲和模板时改范围，第 2、3 步为 S22',
    at({ step: 'template' }),
    [{ type: 'confirmScope', scope: edited }],
    { scope: edited, stale_flags: { outline: true, template: true } },
  ),
  row(
    'AC-12-3',
    '标成 S22 后再看大纲，原文还在且第 2–4 步仍要确认',
    done,
    [edit(edited), { type: 'goto', step: 'outline' }],
    { step: 'outline', scope: edited, stale_flags: steps2to4 },
  ),
  row(
    'AC-12-8',
    '第 2 或第 3 步已是 S22 时不能把生成当成新结果',
    at({
      step: 'template',
      status: 'succeeded',
      generated: true,
      stale_flags: { outline: true, template: true },
    }),
    [generated],
  ),
];

function marksOf(stale: PptStaleFlags) {
  const cell = (flag: boolean | undefined) => (flag ? PPT_STALE_CELL : null);
  const key = (flag: boolean | undefined) => (flag ? PPT_STALE_COPY_KEY : null);
  return [
    { step: 'scope', n: 1, cell: null, copyKey: null },
    { step: 'outline', n: 2, cell: cell(stale.outline), copyKey: key(stale.outline) },
    { step: 'template', n: 3, cell: cell(stale.template), copyKey: key(stale.template) },
    { step: 'generate', n: 4, cell: cell(stale.generate), copyKey: key(stale.generate) },
  ];
}

describe('ppt steps reducer', () => {
  it.each(rows)('$ac: $name', (item) => {
    const scopeBefore = JSON.stringify(item.start.scope);
    const outlineBefore = JSON.stringify(item.start.outline);
    let next = item.start;
    for (const action of item.actions) {
      const stepBefore = next.step;
      next = pptStepsReducer(next, action);
      if (action.type === 'confirmScope' || action.type === 'editScope') {
        expect(next.step).toBe(stepBefore);
      }
    }
    expect(JSON.stringify(item.start.scope)).toBe(scopeBefore);
    expect(JSON.stringify(item.start.outline)).toBe(outlineBefore);
    if (item.unchanged) {
      expect(next).toBe(item.start);
      return;
    }
    const expected = { ...item.start, ...item.patch };
    expect(next).toMatchObject({
      step: expected.step,
      scopeConfirmed: expected.scopeConfirmed,
      scope: expected.scope,
      outline: expected.outline,
      templateId: expected.templateId,
      templateSelected: expected.templateSelected,
      generated: expected.generated,
      status: expected.status,
      stale_flags: expected.stale_flags,
    });
    expect(pptStepMarks(next)).toEqual(marksOf(expected.stale_flags));
  });

  it('AC-12-3: 确认范围后改传入的章节数组，状态里的副本不变', () => {
    const chapters = ['第1章'];
    const next = pptStepsReducer(pptStepsState(), {
      type: 'confirmScope',
      scope: { ...scope, focus_chapters: chapters },
    });
    chapters.push('第9章');
    expect(next.scope.focus_chapters).toEqual(['第1章']);
    expect(next.step).toBe('scope');
  });

  it('AC-12-8: S22 文案键 ppt.stale 是附录 F「范围已修改，请重新确认大纲」', () => {
    expect(PPT_STALE_CELL).toBe('S22');
    expect(COPY[PPT_STALE_COPY_KEY]).toBe('范围已修改，请重新确认大纲');
  });
});
