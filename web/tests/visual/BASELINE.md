# prep-states baseline

T44-05 reshot after T44-01..04. Chromium only. `REGION_MAX_DIFF` stays 0.005. `INCLUDE_AA` stays false.

## Browser

- Playwright browser build: chromium-1248
- Path: `D:\codeSpace\BigModel\laoji\.pw-browsers` (`PLAYWRIGHT_BROWSERS_PATH`)
- Binary: `chromium-1248\chrome-win64\chrome.exe`
- Chrome for Testing: 156.0.8078.4 (FileVersion and ProductVersion)

## Fonts

`web/src/app/prep/states/board.css` loads these faces. PrepCJK uses the local static cuts so weight 700 and 800 stay Bold.

| Role | Family | File | SHA256 |
| --- | --- | --- | --- |
| UI | Nunito (PrepNunito, weight 200–1000) | `web/public/fonts/Nunito-wght.ttf` | `bb55a5ca5c2042335b3991af27c4d0705d0ef41cac6164ac737fd8f2a1e85207` |
| Numbers | Baloo 2 (PrepBaloo, weight 400–800) | `web/public/fonts/Baloo2-wght.ttf` | `d47a6852548059b1db49a1319d06d499d546c3fa2237cf9eee9c43c8abb025c2` |
| CJK 400 | Noto Sans SC Regular | `C:\Windows\Fonts\Noto Sans SC (TrueType).otf` | `a2b93e6c2db05d6bbbf6f27d413ec73269735b7b679019c8a5aa9670ff0ffbf2` |
| CJK 700 and 800 | Noto Sans SC Bold | `C:\Windows\Fonts\Noto Sans SC Bold (TrueType).otf` | `d1961be1161ea1be08496c920862d06ea5c23a757628f4fd69368de1d9f51bed` |

## Viewport

- 1440 × 2860 CSS pixels (`FRAME` in `web/tests/visual.config.ts`)
- `deviceScaleFactor`: 1
- locale `zh-CN`, `colorScheme` light, `reducedMotion` reduce
- Screenshot waits for `[data-cell="S36"]`, then disables animation and transition

## Capture

From `web/`, with no `SUPABASE_*` in the environment:

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = 'D:\codeSpace\BigModel\laoji\.pw-browsers'
$env:APP_ENV = 'dev'
npx vitest run tests/visual/prep-states-pixel.test.ts --maxWorkers=4
```

The file is the full-page PNG that test takes in headless Chromium (the same launch, viewport, and style tag). Do not regenerate it from another browser or scale.

## Baseline

- File: `web/tests/visual/baseline/prep-states.png`
- SHA256: `66d671ee6c008b622db552b71fe513899f5af2749e82f6aa081c6616775f4028`
- Size: 1440 × 2860

## Commit

PNG commit: `56115cf50de12f434068a536a1b96d1201c86b01`
