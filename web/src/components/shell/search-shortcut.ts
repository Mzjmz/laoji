'use client';
/**
 * C7d/Q3-03 残留：登录后外壳的 Ctrl+K / Cmd+K。
 * 打开检索页；已经在检索页则聚焦检索框。
 * 文本输入和可编辑区不拦截。窗口上只挂一个监听。
 */

/** 与 `app/knowledge/search` 一致。 */
export const KNOWLEDGE_SEARCH_PATH = '/knowledge/search';

/** SearchScreen 检索框的 id。已在检索页时聚焦这一格。 */
export const KNOWLEDGE_SEARCH_INPUT_ID = 'knowledge-search-q';

const NON_TEXT_INPUT = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

/**
 * contenteditable 的本机取值。jsdom 不一定实现 isContentEditable，所以同时看属性。
 * 空串、true、plaintext-only 都算可编辑；false 明确不可编辑；没写则继续往父节点看。
 */
function contentEditableMode(node: HTMLElement): 'editable' | 'locked' | 'inherit' {
  if (node.isContentEditable === true) return 'editable';
  const raw = node.getAttribute('contenteditable');
  if (raw === null) return 'inherit';
  const value = raw.toLowerCase();
  if (value === 'false') return 'locked';
  if (value === '' || value === 'true' || value === 'plaintext-only') return 'editable';
  return 'inherit';
}

/** 文本框、多行输入、contenteditable。这些地方把 Ctrl/Cmd+K 留给系统。 */
function isTextEditingTarget(target: EventTarget | null): boolean {
  let node: Node | null = target instanceof Node ? target : null;
  while (node) {
    if (node instanceof HTMLInputElement) {
      const type = (node.type || 'text').toLowerCase();
      return !NON_TEXT_INPUT.has(type);
    }
    if (node instanceof HTMLTextAreaElement) return true;
    if (node instanceof HTMLElement) {
      const mode = contentEditableMode(node);
      if (mode === 'editable') return true;
      if (mode === 'locked') return false;
    }
    node = node.parentNode;
  }
  return false;
}

function isKnowledgeSearchPath(path: string): boolean {
  const bare = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  return bare === KNOWLEDGE_SEARCH_PATH;
}

/** Ctrl 或 Cmd，加上物理键 KeyK。不含 Alt、Shift，也不含按住不放的重复。 */
function isSearchShortcut(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.repeat || event.altKey || event.shiftKey) return false;
  if (!event.metaKey && !event.ctrlKey) return false;
  return event.code === 'KeyK';
}

export function handleSearchShortcut(
  event: KeyboardEvent,
  path: string,
  push: (href: string) => void,
): void {
  if (!isSearchShortcut(event)) return;
  if (isTextEditingTarget(event.target)) return;
  event.preventDefault();
  if (isKnowledgeSearchPath(path)) {
    document.getElementById(KNOWLEDGE_SEARCH_INPUT_ID)?.focus();
    return;
  }
  push(KNOWLEDGE_SEARCH_PATH);
}

type ShortcutHandler = (event: KeyboardEvent) => void;

/** 后注册的覆盖先注册的，避免同一个按键推进两次。 */
const handlers = new Set<ShortcutHandler>();

function onWindowKeyDown(event: KeyboardEvent): void {
  const list = [...handlers];
  const latest = list[list.length - 1];
  latest?.(event);
}

/** 多个外壳同时在时，窗口上仍然只有这一个 keydown。 */
export function bindSearchShortcut(handler: ShortcutHandler): () => void {
  const install = handlers.size === 0;
  handlers.add(handler);
  if (install) window.addEventListener('keydown', onWindowKeyDown);
  return () => {
    handlers.delete(handler);
    if (handlers.size === 0) window.removeEventListener('keydown', onWindowKeyDown);
  };
}
