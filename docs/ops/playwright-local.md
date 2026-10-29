# Local Playwright kit (boss PC)

Installed 2026-10-29 (approved by the boss 11:02 UTC+8). Nothing is installed globally.

| Item | Version | Location |
|---|---|---|
| @playwright/test | 1.64.1 | web/package.json devDependencies (already locked) |
| pixelmatch | 8.0.0 | web/package.json devDependencies |
| pngjs | 7.0.0 | web/package.json devDependencies (types: tests/visual/pngjs.d.ts) |
| @axe-core/playwright | 4.14.0 | web/package.json devDependencies |
| chromium (+ headless shell) | build 1248 | D:\codeSpace\BigModel\laoji\.pw-browsers |
| python-pptx | 1.0.2 (Python 3.12.1) | venv D:\codeSpace\BigModel\laoji\.venv |

WebKit is not installed, so run e2e with `--project=chromium` only.

## Run

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH='D:\codeSpace\BigModel\laoji\.pw-browsers'
$env:APP_ENV='dev'
cd web
.\node_modules\.bin\vitest.cmd run tests/visual --maxWorkers=4     # pixel tests
.\node_modules\.bin\playwright.cmd test --project=chromium        # e2e + axe
D:\codeSpace\BigModel\laoji\.venv\Scripts\python.exe -c "import pptx"
```

Note: tests/visual/prep-states-pixel.test.ts falls back to `.playwright-browsers`
when PLAYWRIGHT_BROWSERS_PATH is unset; always set the variable above.

## Baseline results on a5ed6e8 (2026-10-29)

- Pixel: 4 passed, 29 expected-fail. With it.fails flipped locally, 0 of 29 cells pass
  (region diff 0.03 to 0.10 against the 0.005 limit).
- e2e/axe (chromium): 11 passed, 2 failed of 13.
  - AC-G-8 axe contrast (it.fails) now passes: "expected to fail, but passed"; batch 38 should flip it.
  - AC-G-9 viewport: real failure, /prep/states scrolls horizontally (160px at 1280, 1080px at 360).
