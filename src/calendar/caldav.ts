// 네이버 캘린더 CalDAV 클라이언트 (n2g lib/naver.js에서 옮기고 쓰기를 더함)
// n2g 실측(2026-10-01) 결과:
//   · 아이디 + 애플리케이션 비밀번호로 Basic 인증
//   · 루트 PROPFIND에서 calendar-home-set이 바로 옴
//   · calendar-query는 주소(href)만 주고 내용은 안 줌 → calendar-multiget으로 다시 받음
//   · 캘린더마다 getctag 제공
// 쓰기: 새 일정은 If-None-Match: *, 고치기 · 지우기는 If-Match: <etag>로 그사이 바뀐 일정을 덮지 않는다.

import { first, textOf, hasEl, responses, escapeXml } from './xml.js';
import { ToolError } from '../util.js';

const XML_HEAD = '<?xml version="1.0" encoding="utf-8"?>\n';
const PF_PRINCIPAL = XML_HEAD + '<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:current-user-principal/><C:calendar-home-set/></D:prop></D:propfind>';
const PF_HOME = XML_HEAD + '<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><C:calendar-home-set/></D:prop></D:propfind>';
const PF_CALENDARS = XML_HEAD + '<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/" xmlns:A="http://apple.com/ns/ical/"><D:prop><D:resourcetype/><D:displayname/><CS:getctag/><C:supported-calendar-component-set/><A:calendar-color/><D:current-user-privilege-set/></D:prop></D:propfind>';

const icsUtc = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const decodeSafe = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
const normPath = (u: string) => { try { return decodeSafe(new URL(u).pathname).replace(/\/+$/, ''); } catch { return String(u).replace(/\/+$/, ''); } };

export function normColor(c: string) {
  const m = String(c || '').trim().match(/^#?([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?$/);
  return m ? `#${m[1].toLowerCase()}` : null;
}

export interface Calendar {
  key: string;
  url: string;
  name: string;
  color: string | null;
  ctag: string | null;
  components: string[];
  writable: boolean | null;
}

export interface Resource { href: string; url: string; etag: string | null; ics: string }

type Fetch = typeof globalThis.fetch;

export class NaverCalDAV {
  base: string;
  private auth: string;
  private home: string | null = null;
  private calendars: Calendar[] | null = null;
  requests = 0;

  constructor(
    { user, password, base }: { user: string; password: string; base: string },
    private fetchImpl: Fetch = globalThis.fetch,
    private timeoutMs = 20000,
  ) {
    this.base = base.replace(/\/+$/, '');
    this.auth = 'Basic ' + Buffer.from(`${user}:${password}`, 'utf8').toString('base64');
  }

  async request(method: string, url: string, { depth, body, headers: extra, contentType }: { depth?: number; body?: string; headers?: Record<string, string>; contentType?: string } = {}) {
    const headers: Record<string, string> = { Authorization: this.auth, 'User-Agent': 'naver-mcp (+https://github.com/mrshinds/naver-mcp)', ...extra };
    if (depth !== undefined) headers.Depth = String(depth);
    if (body) headers['Content-Type'] = contentType ?? 'application/xml; charset=utf-8';
    this.requests++;
    let res: Response;
    try {
      res = await this.fetchImpl(url, { method, headers, body, redirect: 'follow', signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (err) {
      const e = err as { cause?: { code?: string }; name?: string };
      throw new ToolError('NAVER_NETWORK', `네이버 캘린더 서버에 연결하지 못했어요 (${e?.cause?.code || e?.name || 'error'})`);
    }
    const text = await res.text();
    if (res.status === 401 || res.status === 403) {
      throw new ToolError('NAVER_AUTH', `네이버 캘린더 로그인에 실패했어요 (${res.status}). 아이디와 애플리케이션 비밀번호를 확인해 주세요.`);
    }
    return { status: res.status, url: res.url || url, text, etag: res.headers.get('etag') };
  }

  async discoverHome() {
    if (this.home) return this.home;
    const find = (r: { text: string; url: string }) => {
      const out: { principal: string | null; home: string | null } = { principal: null, home: null };
      for (const resp of responses(r.text)) {
        const p = resp.props || resp.raw;
        const cup = first(p, 'current-user-principal');
        const chs = first(p, 'calendar-home-set');
        if (cup && !out.principal) { const h = textOf(cup.inner, 'href'); if (h) out.principal = new URL(h, r.url).toString(); }
        if (chs && !out.home) { const h = textOf(chs.inner, 'href'); if (h) out.home = new URL(h, r.url).toString(); }
      }
      return out;
    };
    const root = await this.request('PROPFIND', this.base + '/', { depth: 0, body: PF_PRINCIPAL });
    if (root.status !== 207) throw new ToolError('NAVER_HTTP', `캘린더 주소를 찾지 못했어요 (${root.status})`);
    let { principal, home } = find(root);
    if (!home && principal) {
      const pr = await this.request('PROPFIND', principal, { depth: 0, body: PF_HOME });
      if (pr.status === 207) home = find(pr).home;
    }
    if (!home) throw new ToolError('NAVER_DISCOVERY', '캘린더 홈 주소를 찾지 못했어요');
    this.home = home;
    return home;
  }

  async listCalendars({ fresh = false } = {}): Promise<Calendar[]> {
    if (this.calendars && !fresh) return this.calendars;
    const home = await this.discoverHome();
    const r = await this.request('PROPFIND', home, { depth: 1, body: PF_CALENDARS });
    if (r.status !== 207) throw new ToolError('NAVER_HTTP', `캘린더 목록을 받지 못했어요 (${r.status})`);
    const out: Calendar[] = [];
    for (const resp of responses(r.text)) {
      if (!resp.href) continue;
      const url = new URL(resp.href, r.url).toString();
      if (normPath(url) === normPath(home)) continue;
      const p = resp.props || resp.raw;
      const rt = first(p, 'resourcetype')?.inner || '';
      if (!hasEl(rt, 'calendar')) continue;
      const comps = [...(first(p, 'supported-calendar-component-set')?.inner || '').matchAll(/<(?:[\w.-]+:)?comp\b[^>]*?\bname="([^"]+)"/g)].map((x) => x[1].toUpperCase());
      const privs = first(p, 'current-user-privilege-set')?.inner || '';
      const path = normPath(url);
      out.push({
        key: path.split('/').filter(Boolean).pop() || path,
        url: url.endsWith('/') ? url : url + '/',
        name: textOf(p, 'displayname') || '',
        color: normColor(textOf(p, 'calendar-color')),
        ctag: textOf(p, 'getctag') || null,
        components: comps,
        writable: privs ? /<(?:[\w.-]+:)?(?:all|write|write-content)[\s/>]/.test(privs) : null,
      });
    }
    this.calendars = out;
    return out;
  }

  async findCalendar(ref: string): Promise<Calendar> {
    const cals = await this.listCalendars();
    const c = cals.find((x) => x.key === ref) || cals.find((x) => x.name === ref) || cals.find((x) => x.name.toLowerCase() === ref.toLowerCase());
    if (!c) throw new ToolError('NOT_FOUND', '그런 이름의 캘린더가 없어요. calendar_list로 캘린더 이름이나 key를 확인해 주세요.');
    return c;
  }

  // 기간에 걸치는 묶음(.ics)을 모두 받는다
  async fetchResources(cal: Calendar, window: { startMs: number; endMs: number } | null, { component = 'VEVENT', batchSize = 50 } = {}): Promise<Resource[]> {
    const range = window ? `<C:time-range start="${icsUtc(window.startMs)}" end="${icsUtc(window.endMs)}"/>` : '';
    const q = XML_HEAD + `<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:getetag/><C:calendar-data/></D:prop><C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="${component}">${range}</C:comp-filter></C:comp-filter></C:filter></C:calendar-query>`;
    const r = await this.request('REPORT', cal.url, { depth: 1, body: q });
    if (r.status !== 207) throw new ToolError('NAVER_HTTP', `일정을 불러오지 못했어요 (${r.status})`);
    const found = new Map<string, Resource>();
    const pending: string[] = [];
    for (const resp of responses(r.text)) {
      if (!resp.href) continue;
      const url = new URL(resp.href, r.url).toString();
      if (normPath(url) === normPath(cal.url)) continue;
      const p = resp.props || resp.raw;
      const ics = textOf(p, 'calendar-data');
      const etag = textOf(p, 'getetag') || null;
      if (ics.includes('BEGIN:VCALENDAR')) found.set(resp.href, { href: resp.href, url, etag, ics });
      else pending.push(resp.href);
    }
    for (let i = 0; i < pending.length; i += batchSize) {
      const hrefs = pending.slice(i, i + batchSize);
      const body = XML_HEAD + `<C:calendar-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:getetag/><C:calendar-data/></D:prop>${hrefs.map((h) => `<D:href>${escapeXml(h)}</D:href>`).join('')}</C:calendar-multiget>`;
      const mg = await this.request('REPORT', cal.url, { depth: 1, body });
      if (mg.status !== 207) throw new ToolError('NAVER_HTTP', `일정 내용을 받지 못했어요 (${mg.status})`);
      for (const resp of responses(mg.text)) {
        const p = resp.props || resp.raw;
        const ics = textOf(p, 'calendar-data');
        if (resp.href && ics.includes('BEGIN:VCALENDAR')) {
          found.set(resp.href, { href: resp.href, url: new URL(resp.href, mg.url).toString(), etag: textOf(p, 'getetag') || null, ics });
        }
      }
    }
    return [...found.values()];
  }

  resourceUrl(cal: Calendar, file: string) {
    return new URL(encodeURIComponent(file).replace(/%40/g, '@'), cal.url).toString();
  }

  // 일정 하나를 etag와 함께 받는다.
  // 네이버는 GET 응답에 ETag 머리글을 주지 않아(2026-12-18 실측) calendar-multiget으로 받는다.
  async getResource(url: string, cal?: Calendar): Promise<Resource> {
    const href = new URL(url).pathname;
    const collection = cal ? cal.url : url.replace(/[^/]+$/, '');
    const body = XML_HEAD + `<C:calendar-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:getetag/><C:calendar-data/></D:prop><D:href>${escapeXml(href)}</D:href></C:calendar-multiget>`;
    const mg = await this.request('REPORT', collection, { depth: 1, body });
    if (mg.status === 207) {
      for (const resp of responses(mg.text)) {
        const p = resp.props || resp.raw;
        const ics = textOf(p, 'calendar-data');
        if (ics.includes('BEGIN:VCALENDAR')) return { href: resp.href || href, url, etag: textOf(p, 'getetag') || null, ics };
      }
      throw new ToolError('NOT_FOUND', '그 일정을 찾지 못했어요. 이미 삭제됐을 수 있어요.');
    }
    const r = await this.request('GET', url);
    if (r.status === 404) throw new ToolError('NOT_FOUND', '그 일정을 찾지 못했어요. 이미 삭제됐을 수 있어요.');
    if (r.status !== 200 || !r.text.includes('BEGIN:VCALENDAR')) throw new ToolError('NAVER_HTTP', `일정을 받지 못했어요 (${r.status})`);
    return { href, url, etag: r.etag, ics: r.text };
  }

  async create(url: string, ics: string) {
    const r = await this.request('PUT', url, { body: ics, contentType: 'text/calendar; charset=utf-8', headers: { 'If-None-Match': '*' } });
    if (r.status === 412) throw new ToolError('CONFLICT', '같은 주소의 일정이 이미 있어요');
    if (r.status !== 201 && r.status !== 204 && r.status !== 200) throw new ToolError('NAVER_HTTP', `일정을 만들지 못했어요 (${r.status})`);
    return { etag: r.etag };
  }

  async update(url: string, ics: string, etag: string) {
    const r = await this.request('PUT', url, { body: ics, contentType: 'text/calendar; charset=utf-8', headers: { 'If-Match': etag } });
    if (r.status === 412) throw new ToolError('CONFLICT', '그사이 일정이 바뀌었어요. calendar_get_event로 다시 읽은 뒤 수정해 주세요.');
    if (r.status === 404) throw new ToolError('NOT_FOUND', '그 일정을 찾지 못했어요. 이미 삭제됐을 수 있어요.');
    if (r.status !== 204 && r.status !== 200 && r.status !== 201) throw new ToolError('NAVER_HTTP', `일정을 수정하지 못했어요 (${r.status})`);
    return { etag: r.etag };
  }

  async remove(url: string, etag: string) {
    const r = await this.request('DELETE', url, { headers: { 'If-Match': etag } });
    if (r.status === 412) throw new ToolError('CONFLICT', '그사이 일정이 바뀌었어요. 다시 확인한 뒤 삭제해 주세요.');
    if (r.status === 404) throw new ToolError('NOT_FOUND', '그 일정을 찾지 못했어요. 이미 삭제됐을 수 있어요.');
    if (r.status !== 204 && r.status !== 200) throw new ToolError('NAVER_HTTP', `일정을 삭제하지 못했어요 (${r.status})`);
  }
}
