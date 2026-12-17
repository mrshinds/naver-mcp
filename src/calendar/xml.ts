// WebDAV 응답(XML)을 접두어와 무관하게 읽는 최소 도구 (n2g lib/xml.js에서 옮김)
// 서버마다 d:, D:, 접두어 없음 등 표기가 달라서, 로컬 이름으로만 찾는다.

const PFX = '(?:[A-Za-z_][\\w.-]*:)?';
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const escapeXml = (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function decodeEntities(s: string): string {
  return s.replace(/&(#[xX][0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (_: string, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(code); } catch { return ''; }
    }
    return ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" } as Record<string, string>)[e];
  });
}

export function xmlText(s: string | null | undefined): string {
  if (!s) return '';
  let out = '';
  let last = 0;
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    out += decodeEntities(s.slice(last, m.index).replace(/<[^>]+>/g, '')) + m[1];
    last = re.lastIndex;
  }
  out += decodeEntities(s.slice(last).replace(/<[^>]+>/g, ''));
  return out;
}

export interface El { attrs: string; inner: string }

export function elements(xml: string | null | undefined, name: string): El[] {
  const out: El[] = [];
  if (!xml) return out;
  const n = escapeRe(name);
  const openAny = new RegExp(`<(${PFX})${n}((?:\\s[^>]*?)?)(\\/?)>`, 'g');
  let m: RegExpExecArray | null;
  while ((m = openAny.exec(xml))) {
    const prefix = escapeRe(m[1]);
    if (m[3] === '/') { out.push({ attrs: m[2] || '', inner: '' }); continue; }
    const open = new RegExp(`<${prefix}${n}(?:\\s[^>]*?)?(\\/?)>`, 'g');
    const close = new RegExp(`<\\/${prefix}${n}\\s*>`, 'g');
    let depth = 1;
    let pos = openAny.lastIndex;
    const start = pos;
    let end = -1;
    while (depth > 0) {
      open.lastIndex = pos;
      close.lastIndex = pos;
      const o = open.exec(xml);
      const c = close.exec(xml);
      if (!c) break;
      if (o && o.index < c.index) {
        if (o[1] !== '/') depth++;
        pos = open.lastIndex;
      } else {
        depth--;
        pos = close.lastIndex;
        if (depth === 0) end = c.index;
      }
    }
    if (end < 0) break;
    out.push({ attrs: m[2] || '', inner: xml.slice(start, end) });
    openAny.lastIndex = pos;
  }
  return out;
}

export const first = (xml: string | null | undefined, name: string): El | null => elements(xml, name)[0] || null;
export const textOf = (xml: string | null | undefined, name: string): string => { const e = first(xml, name); return e ? xmlText(e.inner).trim() : ''; };
export const hasEl = (xml: string | null | undefined, name: string): boolean => !!xml && new RegExp(`<${PFX}${escapeRe(name)}[\\s/>]`).test(xml);

// multistatus → [{ href, props(200 propstat만), raw }]
export function responses(xml: string): { href: string; props: string; raw: string }[] {
  return elements(xml, 'response').map(({ inner }) => {
    const okProps = elements(inner, 'propstat')
      .filter((ps) => /\b200\b/.test(textOf(ps.inner, 'status')))
      .map((ps) => (first(ps.inner, 'prop') || { inner: '' }).inner)
      .join('\n');
    return { href: textOf(inner, 'href'), props: okProps, raw: inner };
  });
}
