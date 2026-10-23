'use client';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

function fromCode(c: number): string {
  return Number.isFinite(c) && c >= 0 && c <= 0x10ffff ? String.fromCodePoint(c) : '';
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => fromCode(Number.parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d: string) => fromCode(Number.parseInt(d, 10)))
    .replace(/&colon;/gi, ':')
    .replace(/&amp;/gi, '&');
}

/** 只允许 http、https、mailto。先去掉控制字符和空白，拦 javascript: / data:。 */
function safeHref(raw: string): string | null {
  let s = raw.trim();
  for (let i = 0; i < 4; i++) {
    const next = decodeEntities(s).replace(/[\u0000-\u001F\u007F\s]+/g, '');
    if (next === s) break;
    s = next;
  }
  if (!/^(https?:\/\/|mailto:)/i.test(s)) return null;
  if (/[\s"'<>`]/.test(s)) return null;
  return s;
}

function renderLink(label: string, href: string, key: string) {
  const safe = safeHref(href);
  if (!safe) return <span key={key}>{label}</span>;
  const external = /^https?:/i.test(safe);
  return (
    <a
      key={key}
      href={safe}
      className="text-primary underline"
      {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
    >
      {label}
    </a>
  );
}

/** 行内只产出 React 节点，不走 HTML 字符串。图片只留 alt，不生成 img。 */
function parseInline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  let buf = '';
  let i = 0;
  let n = 0;
  const flush = () => {
    if (!buf) return;
    out.push(buf);
    buf = '';
  };
  const push = (node: ReactNode) => {
    flush();
    out.push(node);
  };
  while (i < text.length) {
    if (text.startsWith('**', i)) {
      const end = text.indexOf('**', i + 2);
      if (end !== -1) {
        push(<strong key={`${keyBase}-b${n++}`}>{text.slice(i + 2, end)}</strong>);
        i = end + 2;
        continue;
      }
    }
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end !== -1) {
        push(
          <code key={`${keyBase}-c${n++}`} className="rounded bg-muted px-1 text-xs">
            {text.slice(i + 1, end)}
          </code>,
        );
        i = end + 1;
        continue;
      }
    }
    if (text[i] === '!' && text[i + 1] === '[') {
      const close = text.indexOf(']', i + 2);
      const paren = close !== -1 && text[close + 1] === '(' ? text.indexOf(')', close + 2) : -1;
      if (close !== -1 && paren !== -1) {
        push(<span key={`${keyBase}-i${n++}`}>{text.slice(i + 2, close)}</span>);
        i = paren + 1;
        continue;
      }
    }
    if (text[i] === '[') {
      const close = text.indexOf(']', i + 1);
      const paren = close !== -1 && text[close + 1] === '(' ? text.indexOf(')', close + 2) : -1;
      if (close !== -1 && paren !== -1) {
        push(
          renderLink(text.slice(i + 1, close), text.slice(close + 2, paren), `${keyBase}-a${n++}`),
        );
        i = paren + 1;
        continue;
      }
    }
    if (text[i] === '*' && text[i + 1] !== '*') {
      const end = text.indexOf('*', i + 1);
      if (end > i + 1) {
        push(<em key={`${keyBase}-e${n++}`}>{text.slice(i + 1, end)}</em>);
        i = end + 1;
        continue;
      }
    }
    buf += text[i];
    i += 1;
  }
  flush();
  return out;
}

function inlineLines(lines: string[], keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  lines.forEach((line, idx) => {
    if (idx > 0) out.push(<br key={`${keyBase}-br${idx}`} />);
    out.push(...parseInline(line, `${keyBase}-${idx}`));
  });
  return out;
}

const isFence = (line: string) => line.trim().startsWith('```');
const isSpecial = (line: string) =>
  isFence(line) ||
  /^(#{1,3})\s+/.test(line) ||
  /^[-*]\s+/.test(line) ||
  /^\d+\.\s+/.test(line) ||
  line.startsWith('>');

function renderBlocks(source: string): ReactNode[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (isFence(line)) {
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !isFence(lines[i] ?? '')) {
        code.push(lines[i] ?? '');
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <pre key={k} className="overflow-x-auto rounded bg-muted p-2 text-xs">
          <code>{code.join('\n')}</code>
        </pre>,
      );
      k += 1;
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      const Tag = (level === 1 ? 'h1' : level === 2 ? 'h2' : 'h3') as 'h1' | 'h2' | 'h3';
      blocks.push(
        <Tag key={k} className={level === 1 ? 'text-base text-ink' : 'text-sm text-ink'}>
          {parseInline(heading[2] ?? '', `h${k}`)}
        </Tag>,
      );
      k += 1;
      i += 1;
      continue;
    }
    if (/^[-*]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
      const ordered = /^\d+\.\s+/.test(line);
      const items: string[] = [];
      const re = ordered ? /^\d+\.\s+/ : /^[-*]\s+/;
      while (i < lines.length && re.test(lines[i] ?? '')) {
        items.push((lines[i] ?? '').replace(re, ''));
        i += 1;
      }
      const List = ordered ? 'ol' : 'ul';
      blocks.push(
        <List key={k} className={ordered ? 'list-decimal pl-4' : 'list-disc pl-4'}>
          {items.map((item, idx) => (
            <li key={idx}>{parseInline(item, `li${k}-${idx}`)}</li>
          ))}
        </List>,
      );
      k += 1;
      continue;
    }
    if (line.startsWith('>')) {
      const quote: string[] = [];
      while (i < lines.length && (lines[i] ?? '').startsWith('>')) {
        quote.push((lines[i] ?? '').replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <blockquote key={k} className="border-l border-border pl-2 text-fg-2">
          {inlineLines(quote, `q${k}`)}
        </blockquote>,
      );
      k += 1;
      continue;
    }
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && (lines[i] ?? '').trim() !== '' && !isSpecial(lines[i] ?? '')) {
      para.push(lines[i] ?? '');
      i += 1;
    }
    blocks.push(
      <p key={k} className="text-sm text-ink">
        {inlineLines(para, `p${k}`)}
      </p>,
    );
    k += 1;
  }
  return blocks;
}

/** 公共 Markdown。不渲染原始 HTML；链接只允许 http、https、mailto。 */
export function Markdown({ source, className }: { source: string; className?: string }) {
  return (
    <div className={cn('flex flex-col gap-2 text-sm text-ink', className)}>
      {renderBlocks(source)}
    </div>
  );
}
