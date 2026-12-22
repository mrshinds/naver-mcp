// 가짜 네이버 CalDAV 서버 (시험 전용 · 지어낸 자료만)
// 네이버처럼: calendar-query에는 주소만 주고 multiget에서 내용을 준다 · GET에 ETag 머리글을 주지 않는다 ·
// 새 일정은 PUT한 주소가 아니라 「UID.ics」 자리에 둔다 (2026-12-18 실측)
import http from 'node:http';
import { createHash } from 'node:crypto';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const etagOf = (ics) => `"${createHash('md5').update(ics).digest('hex').slice(0, 12)}"`;

export function startCalDAV({ user, password, calendars }) {
  const state = {
    calendars: calendars.map((c) => ({ ...c, items: new Map(Object.entries(c.items || {}).map(([f, ics]) => [f, { ics, etag: etagOf(ics) }])) })),
    log: [],
    afterGet: new Map(), // file → fn(item) : GET 응답 뒤에 다른 기기가 고친 것처럼 바꾼다
  };
  const auth = 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64');

  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const ch of req) body += ch;
    const url = new URL(req.url, 'http://x');
    const path = decodeURIComponent(url.pathname);
    state.log.push({ method: req.method, path, ifMatch: req.headers['if-match'] || null, ifNoneMatch: req.headers['if-none-match'] || null });
    if (req.headers.authorization !== auth) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' }); return res.end(); }

    const ms = (inner) => { res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' }); res.end(`<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:ic="http://apple.com/ns/ical/">${inner}</d:multistatus>`); };
    const home = `/caldav/tester/calendar/`;

    if (req.method === 'PROPFIND' && path === '/') {
      return ms(`<d:response><d:href>/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/caldav/tester/</d:href></d:current-user-principal><cal:calendar-home-set><d:href>${home}</d:href></cal:calendar-home-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`);
    }
    if (req.method === 'PROPFIND' && path === home) {
      const rows = state.calendars.map((c) => `<d:response><d:href>${home}${encodeURIComponent(c.key)}/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><d:displayname>${esc(c.name)}</d:displayname><cs:getctag>${c.items.size}-${[...c.items.values()].map((i) => i.etag).join('')}</cs:getctag><cal:supported-calendar-component-set>${(c.components || ['VEVENT']).map((x) => `<cal:comp name="${x}"/>`).join('')}</cal:supported-calendar-component-set><ic:calendar-color>${c.color || '#3366ccff'}</ic:calendar-color><d:current-user-privilege-set><d:privilege><d:read/></d:privilege>${c.writable === false ? '' : '<d:privilege><d:write/></d:privilege>'}</d:current-user-privilege-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`).join('');
      return ms(`<d:response><d:href>${home}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>${rows}`);
    }
    const m = path.match(/^\/caldav\/tester\/calendar\/([^/]+)\/(.*)$/);
    if (!m) { res.writeHead(404); return res.end(); }
    const cal = state.calendars.find((c) => c.key === m[1]);
    if (!cal) { res.writeHead(404); return res.end(); }
    const file = m[2];

    if (req.method === 'REPORT' && !file) {
      if (body.includes('calendar-multiget')) {
        const hrefs = [...body.matchAll(/<D:href>([^<]+)<\/D:href>/g)].map((x) => x[1].replace(/&amp;/g, '&'));
        // 읽은 직후 다른 기기가 고친 것처럼 바꾸는 시험 장치 (GET · multiget 모두)
        setImmediate(() => hrefs.forEach((h) => {
          const f = decodeURIComponent(h.split('/').pop());
          const hook = state.afterGet.get(f);
          const it = cal.items.get(f);
          if (hook && it) { state.afterGet.delete(f); hook(it); it.etag = etagOf(it.ics); }
        }));
        return ms(hrefs.map((h) => {
          const f = decodeURIComponent(h.split('/').pop());
          const it = cal.items.get(f);
          if (!it) return `<d:response><d:href>${esc(h)}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`;
          return `<d:response><d:href>${esc(h)}</d:href><d:propstat><d:prop><d:getetag>${esc(it.etag)}</d:getetag><cal:calendar-data>${esc(it.ics)}</cal:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
        }).join(''));
      }
      const comp = (body.match(/<C:comp-filter name="(VEVENT|VTODO)"/) || [])[1] || 'VEVENT';
      const rows = [...cal.items.entries()].filter(([, it]) => it.ics.includes(`BEGIN:${comp}`))
        .map(([f, it]) => `<d:response><d:href>${home}${encodeURIComponent(cal.key)}/${encodeURIComponent(f)}</d:href><d:propstat><d:prop><d:getetag>${esc(it.etag)}</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`);
      return ms(rows.join(''));
    }
    if (req.method === 'GET') {
      const it = cal.items.get(file);
      if (!it) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8' });
      res.end(it.ics);
      const hook = state.afterGet.get(file);
      if (hook) { state.afterGet.delete(file); hook(it); it.etag = etagOf(it.ics); }
      return;
    }
    if (req.method === 'PUT') {
      if (cal.writable === false) { res.writeHead(403); return res.end(); }
      const cur = cal.items.get(file);
      if (req.headers['if-none-match'] === '*' && cur) { res.writeHead(412); return res.end(); }
      if (req.headers['if-match'] && (!cur || cur.etag !== req.headers['if-match'])) { res.writeHead(412); return res.end(); }
      // 서버가 저장하면서 내용을 바꾸는 상황을 흉내 내는 시험 장치
      if (state.onPut) body = state.onPut(body);
      const etag = etagOf(body);
      const uid = (body.match(/^UID:(.+)$/m) || [])[1]?.trim();
      const stored = !cur && uid ? `${uid}.ics` : file;
      cal.items.set(stored, { ics: body, etag });
      res.writeHead(cur ? 204 : 201);
      return res.end();
    }
    if (req.method === 'DELETE') {
      const cur = cal.items.get(file);
      if (!cur) { res.writeHead(404); return res.end(); }
      if (req.headers['if-match'] && cur.etag !== req.headers['if-match']) { res.writeHead(412); return res.end(); }
      cal.items.delete(file);
      res.writeHead(204);
      return res.end();
    }
    res.writeHead(405);
    res.end();
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, state, close: () => new Promise((r) => server.close(r)) })));
}
