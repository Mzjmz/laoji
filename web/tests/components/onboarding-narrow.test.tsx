// @vitest-environment jsdom
/** FE-7 P03：360/375/390 单列岗位卡，未选岗位时主按钮不可用。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { renderWithProviders } from './render-with-providers';
import { NARROW_WIDTHS, assertNarrow, assertNoFixedWidth, setViewport } from '../narrow';

const replace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  usePathname: () => '/onboarding',
  useSearchParams: () => new URLSearchParams(),
}));
import { OnboardingScreen } from '@/app/onboarding/_components/OnboardingScreen';

beforeEach(() => replace.mockReset());
afterEach(() => cleanup());

describe('FE-7 P03 引导窄屏', () => {
  for (const width of NARROW_WIDTHS) {
    it(`AC-03-4 宽度 ${width}：未选岗位时主按钮不可用，岗位卡单列且无固定宽度`, () => {
      setViewport(width);
      renderWithProviders(<OnboardingScreen />);
      const main = screen.getByRole('main');
      assertNarrow(main);
      const list = main.querySelector('ul');
      expect(list?.className).toContain('grid-cols-1');
      expect(list?.className).toContain('sm:grid-cols-3');
      const confirm = screen.getByTestId('onboarding-confirm') as HTMLButtonElement;
      expect(confirm.disabled).toBe(true);
      expect(confirm.className).toContain('w-full');
      expect(document.querySelector('[data-copy-key="onboarding.need_role"]')).toBeTruthy();
      const card = screen.getByRole('checkbox', { name: /数据仓库/ });
      expect(card.className).toContain('min-h-11');
      expect(card.className).toContain('w-full');
      fireEvent.click(card);
      expect(confirm.disabled).toBe(false);
      assertNoFixedWidth();
    });
  }
});
