// @vitest-environment jsdom
/**
 * AC-12-11：模板步骤有 3 套（糖果紫默认、水墨雅致、清爽蓝），单选，键盘可达 radiogroup。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  PPT_TEMPLATE_DEFAULT_ID,
  TemplateStep,
  type PptTemplateOption,
} from '@/components/ppt/TemplateStep';

const TEMPLATES: PptTemplateOption[] = [
  { id: 'candy_purple', name: '糖果紫', thumbnail_url: '/tpl/candy.png' },
  { id: 'ink_wash', name: '水墨雅致', thumbnail_url: '/tpl/ink.png' },
  { id: 'clear_blue', name: '清爽蓝', thumbnail_url: '/tpl/clear.png' },
];

afterEach(() => {
  cleanup();
});

function radio(name: string): HTMLInputElement {
  return screen.getByRole('radio', { name }) as HTMLInputElement;
}

function Harness({ initial = null as string | null }: { initial?: string | null }) {
  const [value, setValue] = useState<string | null>(initial);
  return (
    <TemplateStep
      templates={TEMPLATES}
      value={value}
      onSelect={(id) => {
        setValue(id);
      }}
    />
  );
}

describe('TemplateStep', () => {
  it('AC-12-11: 查看有 3 套：糖果紫、水墨雅致、清爽蓝', () => {
    render(
      <TemplateStep templates={TEMPLATES} value={PPT_TEMPLATE_DEFAULT_ID} onSelect={() => {}} />,
    );
    const group = screen.getByRole('radiogroup', { name: '模板' });
    expect(group.getAttribute('data-testid')).toBe('ppt-template-step');
    expect(screen.getAllByRole('radio').map((el) => (el as HTMLInputElement).value)).toEqual([
      'candy_purple',
      'ink_wash',
      'clear_blue',
    ]);
    expect(screen.getByRole('radio', { name: '糖果紫' }).getAttribute('value')).toBe(
      'candy_purple',
    );
    expect(screen.getByRole('radio', { name: '水墨雅致' }).getAttribute('value')).toBe('ink_wash');
    expect(screen.getByRole('radio', { name: '清爽蓝' }).getAttribute('value')).toBe('clear_blue');
    const thumbs = [...group.querySelectorAll('img')].map((img) => img.getAttribute('src'));
    expect(thumbs).toEqual(['/tpl/candy.png', '/tpl/ink.png', '/tpl/clear.png']);
  });

  it('AC-12-11: 未传 value、null 或空串时选中糖果紫且不回调', () => {
    const onSelect = vi.fn();
    const { rerender } = render(<TemplateStep templates={TEMPLATES} onSelect={onSelect} />);
    expect(radio('糖果紫').checked).toBe(true);
    expect(radio('水墨雅致').checked).toBe(false);
    expect(radio('清爽蓝').checked).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();

    rerender(<TemplateStep templates={TEMPLATES} value={null} onSelect={onSelect} />);
    expect(radio('糖果紫').checked).toBe(true);
    expect(radio('水墨雅致').checked).toBe(false);

    rerender(<TemplateStep templates={TEMPLATES} value="" onSelect={onSelect} />);
    expect(radio('糖果紫').checked).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('AC-12-11: 单选，点选一套后只保留该套', () => {
    const onSelect = vi.fn();
    const { rerender } = render(
      <TemplateStep templates={TEMPLATES} value={null} onSelect={onSelect} />,
    );
    fireEvent.click(radio('水墨雅致'));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('ink_wash');

    rerender(<TemplateStep templates={TEMPLATES} value="ink_wash" onSelect={onSelect} />);
    expect(radio('水墨雅致').checked).toBe(true);
    expect(radio('糖果紫').checked).toBe(false);
    expect(radio('清爽蓝').checked).toBe(false);

    fireEvent.click(radio('清爽蓝'));
    expect(onSelect).toHaveBeenLastCalledWith('clear_blue');
    rerender(<TemplateStep templates={TEMPLATES} value="clear_blue" onSelect={onSelect} />);
    expect(radio('清爽蓝').checked).toBe(true);
    expect(radio('水墨雅致').checked).toBe(false);
    expect(radio('糖果紫').checked).toBe(false);
    expect(
      screen.getAllByRole('radio').filter((el) => (el as HTMLInputElement).checked),
    ).toHaveLength(1);
  });

  it('AC-12-11: radiogroup 键盘可达，方向键单选并绕回', () => {
    render(<Harness />);
    const candy = radio('糖果紫');
    const ink = radio('水墨雅致');
    const blue = radio('清爽蓝');
    expect(candy.tabIndex).toBe(0);
    expect(ink.tabIndex).toBe(-1);
    expect(blue.tabIndex).toBe(-1);

    candy.focus();
    expect(document.activeElement).toBe(candy);

    fireEvent.keyDown(candy, { key: 'ArrowDown' });
    expect(radio('水墨雅致').checked).toBe(true);
    expect(radio('糖果紫').checked).toBe(false);
    expect(radio('清爽蓝').checked).toBe(false);
    expect(document.activeElement).toBe(radio('水墨雅致'));

    fireEvent.keyDown(radio('水墨雅致'), { key: 'ArrowRight' });
    expect(radio('清爽蓝').checked).toBe(true);
    expect(document.activeElement).toBe(radio('清爽蓝'));

    fireEvent.keyDown(radio('清爽蓝'), { key: 'ArrowDown' });
    expect(radio('糖果紫').checked).toBe(true);
    expect(radio('清爽蓝').checked).toBe(false);

    fireEvent.keyDown(radio('糖果紫'), { key: 'ArrowUp' });
    expect(radio('清爽蓝').checked).toBe(true);
    expect(radio('糖果紫').checked).toBe(false);
    expect(radio('水墨雅致').checked).toBe(false);
  });

  it('AC-12-11: 已传入清爽蓝时不回落到糖果紫', () => {
    render(<TemplateStep templates={TEMPLATES} value="clear_blue" onSelect={() => {}} />);
    expect(radio('清爽蓝').checked).toBe(true);
    expect(radio('糖果紫').checked).toBe(false);
    expect(radio('清爽蓝').tabIndex).toBe(0);
    expect(radio('糖果紫').tabIndex).toBe(-1);
  });
});
