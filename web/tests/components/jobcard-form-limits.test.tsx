// @vitest-environment jsdom
/**
 * AC-09-1 / AC-09-16，岗位卡弹窗。
 * JD 按码点计（`[...s].length`），与 limits-consistency、validate.ts 的 str 同一规则。
 * 不覆盖 limits-consistency 的空间名、分类名、条目标题、要点、昵称。
 * 不重复 prep-ui 的 BMP「岗」×49/50，也不重复 UploadZone 纯函数和简历服务端用例。
 * 和 PRD v2.7 / openapi 不一致时用 it.fails 锁住，不改产品代码。文案只用附录 F 已有 key。
 *
 * jsdom 的 File 被 undici 收成 filename="blob"，现有上传 mock 会当成未知扩展名。
 * 表单放进 FormData 的仍是原来的 File。发出前按这个 File.name 重写 multipart，mock 才能按真实文件名入库。
 */
import { File as NodeFile } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { JobCardForm } from '@/components/prep/JobCardForm';
import { MAX_UPLOAD_BYTES } from '@/components/ui/UploadZone';
import { t } from '@/lib/i18n';
import type { PrepCard } from '@/lib/prep/types';
import { server } from '@/mocks/node';
import { renderWithProviders } from './render-with-providers';

/** 单个 emoji：1 个码点，2 个 UTF-16 码元。 */
const SMILE = '\u{1F600}';
/** 家庭表情：男 ZWJ 女 ZWJ 女孩。5 个码点，8 个 UTF-16 码元，1 个字素簇。 */
const FAMILY = '\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}';
const FAMILY_CPS = 5;

const codePoints = (value: string) => [...value].length;

/** 恰好 n 个码点，末尾是一个 emoji，因此 UTF-16 长度比码点多 1。 */
function withSmile(n: number): string {
  return `${'岗'.repeat(n - 1)}${SMILE}`;
}

/** 恰好 n 个码点，含家庭表情。字素簇个数小于码点个数。 */
function withFamily(n: number): string {
  const families = Math.floor(n / FAMILY_CPS);
  return `${FAMILY.repeat(families)}${'岗'.repeat(n - families * FAMILY_CPS)}`;
}

const saved: PrepCard[] = [];
let filePosts = 0;
let cardPosts = 0;
/** 模块加载时的 jsdom File。测试里会把全局 File 换成 node 的 File，让 mock 的 instanceof 对上解析结果。 */
const DomFile = globalThis.File;
/** FormData 交还的包装没有 arrayBuffer。按文件名把构造时的字节送回去。 */
const bytesByName = new Map<string, Uint8Array>();
let restoreFetch = () => {};

function watchRequest({ request }: { request: Request }) {
  if (request.method !== 'POST') return;
  const path = new URL(request.url).pathname;
  if (path.endsWith('/files')) filePosts += 1;
  else if (path.endsWith('/job-cards')) cardPosts += 1;
}

function filePart(value: FormDataEntryValue | null): File | null {
  if (!value || typeof value === 'string') return null;
  if (typeof value.name !== 'string' || !value.name) return null;
  return value;
}

function fileBytes(file: File): Uint8Array {
  return bytesByName.get(file.name) ?? new Uint8Array();
}

/** 用表单里的文件名重写 multipart。字节仍是那个 File 的内容。 */
function encodeResume(file: File, fields: [string, string][], bytes: Uint8Array) {
  const boundary = `----jobcard${Math.random().toString(16).slice(2)}`;
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [
    enc.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type || 'application/octet-stream'}\r\n\r\n`,
    ),
    bytes,
  ];
  for (const [key, field] of fields) {
    chunks.push(
      enc.encode(
        `\r\n--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${field}`,
      ),
    );
  }
  chunks.push(enc.encode(`\r\n--${boundary}--\r\n`));
  const body = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

function bridgeResumeUpload() {
  const real = globalThis.fetch;
  const wrapped: typeof fetch = async (input, init) => {
    const body = init?.body;
    if (!(body instanceof FormData)) return real(input, init);
    const file = filePart(body.get('file'));
    if (!file) return real(input, init);
    const fields: [string, string][] = [];
    for (const key of ['purpose', 'job_card_id']) {
      const field = body.get(key);
      if (typeof field === 'string') fields.push([key, field]);
    }
    const built = encodeResume(file, fields, fileBytes(file));
    const headers = new Headers(init?.headers);
    headers.set('content-type', built.contentType);
    return real(input, { ...init, headers, body: built.body });
  };
  globalThis.fetch = wrapped;
  return () => {
    globalThis.fetch = real;
  };
}

function renderForm() {
  saved.length = 0;
  renderWithProviders(
    <JobCardForm
      mode="create"
      uploadEnabled
      resumes={[]}
      jobsFull={false}
      onClose={() => {}}
      onSaved={(card) => {
        saved.push(card);
      }}
    />,
  );
}

function fillTitle(value = '数据开发') {
  fireEvent.change(screen.getByLabelText('岗位名'), { target: { value } });
}

function fillJd(value: string) {
  fireEvent.change(screen.getByLabelText('JD'), { target: { value } });
}

function jdCounter(): string {
  const area = screen.getByLabelText('JD');
  return area.parentElement?.querySelector('[data-testid="char-count"]')?.textContent ?? '';
}

function jdErrorKey(): string | null {
  return (
    document.querySelector('[data-copy-key="prep.jd_too_short"]')?.getAttribute('data-copy-key') ??
    null
  );
}

async function observeJd(jd: string) {
  cleanup();
  cardPosts = 0;
  filePosts = 0;
  renderForm();
  fillTitle();
  fillJd(jd);
  const counter = jdCounter();
  fireEvent.click(screen.getByRole('button', { name: '保存并解析' }));
  await waitFor(() => {
    if (!jdErrorKey() && cardPosts === 0) throw new Error('still saving');
  });
  return {
    codePoints: codePoints(jd),
    utf16: jd.length,
    counter,
    errorKey: jdErrorKey(),
    errorText: document.querySelector('[data-copy-key="prep.jd_too_short"]')?.textContent ?? null,
    posted: cardPosts,
    saved: saved.length,
  };
}

function resumeInput(): HTMLInputElement {
  const el = screen.getByTestId('resume-field').querySelector('input[type="file"]');
  if (!(el instanceof HTMLInputElement)) throw new Error('missing resume input');
  return el;
}

function resumeCopy(key: string): Element | null {
  return screen.getByTestId('resume-field').querySelector(`[data-copy-key="${key}"]`);
}

/** 文件输入要交出原来的 File。jsdom 会把不是自己的 File 收成字符串 "[object File]"。 */
function chooseResume(file: File) {
  const input = resumeInput();
  const list = {
    0: file,
    length: 1,
    item: (index: number) => (index === 0 ? file : null),
  } as unknown as FileList;
  Object.defineProperty(input, 'files', { configurable: true, value: list });
  fireEvent.change(input);
}

function domFile(name: string, bytes: string, type: string): File {
  bytesByName.set(name, new TextEncoder().encode(bytes));
  return new DomFile([bytes], name, { type });
}

function fileWithSize(name: string, size: number): File {
  const file = domFile(name, 'x', 'application/pdf');
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

function attachedName(): string {
  const field = screen.getByTestId('resume-field');
  const line = [...field.querySelectorAll('p')].find((p) =>
    (p.textContent ?? '').includes('已去除个人信息'),
  );
  return line?.textContent ?? '';
}

function resumeSelect(): HTMLSelectElement {
  return screen.getByLabelText('已有简历') as HTMLSelectElement;
}

beforeEach(() => {
  filePosts = 0;
  cardPosts = 0;
  saved.length = 0;
  bytesByName.clear();
  globalThis.File = NodeFile as unknown as typeof File;
  restoreFetch = bridgeResumeUpload();
  server.events.on('request:start', watchRequest);
});

afterEach(() => {
  restoreFetch();
  globalThis.File = DomFile;
  server.events.removeListener('request:start', watchRequest);
  cleanup();
});

describe('AC-09-1 岗位卡 JD 码点边界', () => {
  // DEFECT: JobCardForm 用 jdLengthIssue，按 String.length（UTF-16 码元）拦截。
  // openapi JobCard.jd_text minLength 50 是 JSON Schema 的字符串长度，即 Unicode 码点。
  // PRD v2.7 AC-09-1 / F09：少于 50 字提交时拦截，提示 prep.jd_too_short。
  // 48 个汉字 + 1 个 emoji = 49 个码点、50 个 UTF-16 码元；家庭表情同样使码点少于 UTF-16。
  // 表单把这两种 49 码点当成够长并提交。
  it.fails('AC-09-1 JD 49 个码点（含 emoji）拦截，提示 prep.jd_too_short', async () => {
    const samples = [withSmile(49), withFamily(49)];
    expect(samples.map(codePoints)).toEqual([49, 49]);
    expect(samples.every((jd) => jd.length > codePoints(jd))).toBe(true);
    const seen = [];
    for (const jd of samples) seen.push(await observeJd(jd));
    expect(
      seen.map(({ counter, errorKey, errorText, posted, saved: n }) => ({
        counter,
        errorKey,
        errorText,
        posted,
        saved: n,
      })),
    ).toEqual([
      {
        counter: '49/20000',
        errorKey: 'prep.jd_too_short',
        errorText: t('prep.jd_too_short'),
        posted: 0,
        saved: 0,
      },
      {
        counter: '49/20000',
        errorKey: 'prep.jd_too_short',
        errorText: t('prep.jd_too_short'),
        posted: 0,
        saved: 0,
      },
    ]);
  });

  it('AC-09-1 JD 50 个码点（含 emoji）可以提交', async () => {
    for (const jd of [withSmile(50), withFamily(50)]) {
      expect(codePoints(jd)).toBe(50);
      expect(jd.length).toBeGreaterThan(50);
      const row = await observeJd(jd);
      expect(row.counter).toBe('50/20000');
      expect(row.errorKey).toBeNull();
      expect(row.posted).toBe(1);
      expect(saved[0]?.jd_text).toBe(jd);
      expect(codePoints(saved[0]?.jd_text ?? '')).toBe(50);
    }
  });
});

describe('AC-09-16 岗位卡简历上传', () => {
  it('AC-09-16 简历选择 .docx 提示 upload.bad_type，不上传', () => {
    renderForm();
    chooseResume(
      domFile(
        'cv.docx',
        'x',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ),
    );
    expect(resumeCopy('upload.bad_type')?.textContent).toBe(t('upload.bad_type', { ext: 'docx' }));
    expect(resumeCopy('upload.too_large')).toBeNull();
    expect(filePosts).toBe(0);
  });

  it('AC-09-16 简历 12MB 提示 upload.too_large，不上传', () => {
    renderForm();
    const file = fileWithSize('cv.pdf', 12 * 1024 * 1024);
    expect(file.size).toBe(12 * 1024 * 1024);
    chooseResume(file);
    expect(resumeCopy('upload.too_large')?.textContent).toBe(t('upload.too_large'));
    expect(resumeCopy('upload.bad_type')).toBeNull();
    expect(filePosts).toBe(0);
  });

  it('AC-09-16 简历恰好 10MB 可以上传', async () => {
    renderForm();
    const file = fileWithSize('cv-10mb.pdf', MAX_UPLOAD_BYTES);
    expect(file.size).toBe(MAX_UPLOAD_BYTES);
    chooseResume(file);
    expect(resumeCopy('upload.too_large')).toBeNull();
    expect(resumeCopy('upload.bad_type')).toBeNull();
    await waitFor(() => expect(attachedName()).toContain('cv-10mb.pdf'));
    expect(filePosts).toBe(1);
    expect(resumeSelect().selectedOptions[0]?.textContent).toBe('cv-10mb.pdf');
  });

  it('AC-09-16 上传成功后可以再选一份替换当前简历', async () => {
    renderForm();
    chooseResume(domFile('first.txt', '第一份', 'text/plain'));
    await waitFor(() => expect(attachedName()).toContain('first.txt'));
    const firstId = resumeSelect().value;
    expect(firstId).not.toBe('');
    chooseResume(domFile('second.txt', '第二份', 'text/plain'));
    await waitFor(() => expect(attachedName()).toContain('second.txt'));
    const select = resumeSelect();
    expect(attachedName()).not.toContain('first.txt');
    expect(select.value).not.toBe(firstId);
    expect(select.selectedOptions[0]?.textContent).toBe('second.txt');
    expect(filePosts).toBe(2);
    fillTitle();
    fillJd('岗'.repeat(50));
    fireEvent.click(screen.getByRole('button', { name: '保存并解析' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]?.resume_file_id).toBe(select.value);
  });
});
