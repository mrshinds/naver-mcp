// 실측 도구 — 진짜 네이버에 붙여 읽기 위주로 확인한다. 내용(제목 · 메일 내용 · 주소)은 화면에 내지 않고 모양만 낸다.
//   1) .env.example을 .env로 복사해 열쇠를 채운다
//   2) npm run build && node tools/measure.mjs
// 쓰는 일: 메일 초안 1통(자기 주소로, 임시보관함)만 만든다. 달력 쓰기 · 메일 보내기는 하지 않는다.
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ImapFlow } from 'imapflow';
import { NaverCalDAV } from '../dist/calendar/caldav.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(ROOT, '.env');
if (!existsSync(envFile)) { console.log('.env가 없어 — .env.example을 복사해 열쇠를 채워 줘'); process.exit(2); }
const env = {};
for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m && m[2]) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
env.NAVER_MCP_ALLOW_SEND = 'false';
env.NAVER_MCP_ALLOW_DELETE = 'false';

const out = { at: new Date().toISOString(), steps: [] };
const step = (name, result) => { out.steps.push({ name, ...result }); console.log(`${result.ok ? 'PASS' : result.skip ? 'SKIP' : 'FAIL'} ${name}${result.note ? ' — ' + result.note : ''}`); };
const shape = (v) => (Array.isArray(v) ? `배열 ${v.length}개` : v && typeof v === 'object' ? `{${Object.keys(v).join(',')}}` : typeof v);

const hasNaver = !!(env.NAVER_ID && env.NAVER_APP_PASSWORD);
const hasMaps = !!(env.NAVER_MAPS_CLIENT_ID && env.NAVER_MAPS_CLIENT_SECRET);
const hasHub = !!(env.NAVER_API_HUB_CLIENT_ID && env.NAVER_API_HUB_CLIENT_SECRET);
console.log(`열쇠: 네이버 ${hasNaver ? '있음' : '없음'} · 지도 ${hasMaps ? '있음' : '없음'} · 장소 검색 ${hasHub ? '있음' : '없음'}`);

// P0-2: IMAP 로그인 — 서버가 주는 실패 문구(내용 없음)를 그대로 본다
if (hasNaver) {
  const c = new ImapFlow({ host: 'imap.naver.com', port: 993, secure: true, auth: { user: env.NAVER_ID, pass: env.NAVER_APP_PASSWORD }, logger: false });
  c.on('error', () => {});
  try {
    await c.connect();
    const caps = [...(c.capabilities?.keys?.() || [])];
    const list = await c.list();
    step('P0-2 IMAP 로그인', { ok: true, note: `편지함 ${list.length}개 · SPECIAL-USE ${caps.includes('SPECIAL-USE') ? '있음' : '없음'} · 특수 편지함 ${list.filter((f) => f.specialUse).map((f) => f.specialUse).join(' ') || '표시 없음'}`, capabilities: caps });
    await c.logout();
  } catch (e) {
    step('P0-2 IMAP 로그인', { ok: false, note: `실패 — 서버 문구: ${String(e.responseText || e.message || '').slice(0, 160)}` });
  }

  // P0-3: VTODO 읽기만
  try {
    const dav = new NaverCalDAV({ user: env.NAVER_ID, password: env.NAVER_APP_PASSWORD, base: 'https://caldav.calendar.naver.com' });
    const cals = await dav.listCalendars();
    const todoCals = cals.filter((x) => x.components.includes('VTODO'));
    const counts = [];
    for (const cal of todoCals) {
      const rs = await dav.fetchResources(cal, null, { component: 'VTODO' });
      counts.push(rs.filter((r) => r.ics.includes('BEGIN:VTODO')).length);
    }
    step('P0-3 VTODO', { ok: true, note: `캘린더 ${cals.length}개 중 VTODO를 받는 캘린더 ${todoCals.length}개 · 받은 할 일 ${counts.join('/') || 0}건`, components: cals.map((x) => x.components.join('+')) });
  } catch (e) {
    step('P0-3 VTODO', { ok: false, note: String(e.code || e.message).slice(0, 120) });
  }
}

// 서버를 띄워 도구로 실측
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, 'dist/index.js')], env: { PATH: process.env.PATH, ...env }, stderr: 'pipe' });
const client = new Client({ name: 'naver-mcp-measure', version: '0' });
await client.connect(transport);
const tools = (await client.listTools()).tools.map((t) => t.name);
step('도구 목록', { ok: true, note: `${tools.length}개 — ${tools.join(' ')}` });
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const t = r.content?.[0]?.text || '';
  return { isError: !!r.isError, text: t, data: r.isError ? null : JSON.parse(t.slice(t.indexOf('{'))) };
};

if (tools.includes('mail_search')) {
  const f = await call('mail_list_folders');
  step('메일 편지함', f.isError ? { ok: false, note: f.text.slice(0, 120) } : { ok: true, note: `${f.data.folders.length}개 · 경로 ${f.data.folders.map((x) => x.path).filter((p) => /[가-힣]/.test(p) || p === 'INBOX').length}개 한글/INBOX` });
  const s = await call('mail_search', { limit: 3 });
  step('메일 찾기', s.isError ? { ok: false, note: s.text.slice(0, 120) } : { ok: true, note: `전체 ${s.data.total}통 · 받은 ${s.data.messages.length}통 · 항목 ${shape(s.data.messages[0])}` });
  const k = await call('mail_search', { query: '안녕', limit: 1 });
  step('메일 찾기(한글 검색어)', k.isError ? { ok: false, note: k.text.slice(0, 120) } : { ok: true, note: `${k.data.total}통` });
  if (!s.isError && s.data.messages[0]) {
    const r = await call('mail_read', { uid: s.data.messages[0].uid, maxChars: 500 });
    step('메일 읽기', r.isError ? { ok: false, note: r.text.slice(0, 120) } : { ok: true, note: `제목 ${r.data.subject.length}자 · 내용 ${r.data.text.length}자 · 첨부 ${r.data.attachments.length}개 · 깨진 글자(�) ${/\uFFFD/.test(r.data.subject + r.data.text) ? '있음' : '없음'}` });
  }
  const me = env.NAVER_ID.includes('@') ? env.NAVER_ID : `${env.NAVER_ID}@naver.com`;
  const d = await call('mail_create_draft', { to: [me], subject: '[naver-mcp 실측] 초안 — 지워도 됨', text: 'naver-mcp 실측으로 만든 초안이야. 보내지 않았어.' });
  step('초안 만들기(자기 주소 · 임시보관함)', d.isError ? { ok: false, note: d.text.slice(0, 160) } : { ok: true, note: `편지함 ${d.data.folder}` });
}

let eventWithPlace = null;
if (tools.includes('calendar_list')) {
  const l = await call('calendar_list');
  step('달력 목록', l.isError ? { ok: false, note: l.text.slice(0, 120) } : { ok: true, note: `${l.data.calendars.length}개 · 읽기 전용 ${l.data.calendars.filter((c) => c.readOnly).length}개` });
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const end = new Date(Date.now() + 9 * 3600000 + 30 * 86400000).toISOString().slice(0, 10);
  const e = await call('calendar_events', { start: today, end, limit: 500 });
  if (e.isError) step('일정 읽기(30일)', { ok: false, note: e.text.slice(0, 120) });
  else {
    step('일정 읽기(30일)', { ok: true, note: `${e.data.count}건 · 반복 ${e.data.events.filter((x) => x.recurring).length}건 · 장소 있음 ${e.data.events.filter((x) => x.location).length}건` });
    eventWithPlace = e.data.events.find((x) => x.location && !x.allDay) || null;
    if (e.data.events[0]) {
      const g = await call('calendar_get_event', { eventId: e.data.events[0].eventId });
      step('일정 하나', g.isError ? { ok: false, note: g.text.slice(0, 120) } : { ok: true, note: `etag ${g.data.etag ? '있음' : '없음'}` });
    }
  }
  const y = await call('calendar_events', { start: `${today.slice(0, 4)}-01-01`, end: `${today.slice(0, 4)}-12-31`, limit: 1000 });
  step('일정 읽기(올해 · 반복 펼침)', y.isError ? { ok: false, note: y.text.slice(0, 120) } : { ok: true, note: `${y.data.count}건${y.data.truncated ? ' (잘림)' : ''}` });
}

if (tools.includes('map_geocode')) {
  const g = await call('map_geocode', { address: '서울특별시 중구 세종대로 110' });
  step('주소 → 좌표', g.isError ? { ok: false, note: g.text.slice(0, 120) } : { ok: g.data.count > 0, note: `${g.data.count}건` });
  const r = await call('map_reverse_geocode', { lat: 37.5663, lng: 126.9779 });
  step('좌표 → 주소', r.isError ? { ok: false, note: r.text.slice(0, 120) } : { ok: !!(r.data.road || r.data.jibun), note: shape(r.data) });
  const d = await call('map_driving_route', { origin: '37.5663,126.9779', destination: '37.4979,127.0276' });
  step('자동차 길(Directions 5)', d.isError ? { ok: false, note: d.text.slice(0, 120) } : { ok: true, note: `${d.data.api} · ${d.data.distanceKm}km · ${d.data.durationMin}분` });
  const via = Array.from({ length: 6 }, (_, i) => ({ lat: 37.56 - i * 0.01, lng: 126.98 + i * 0.008 }));
  const d15 = await call('map_driving_route', { origin: '37.5663,126.9779', destination: '37.4979,127.0276', waypoints: via });
  step('자동차 길(Directions 15)', d15.isError ? { ok: false, note: d15.text.slice(0, 120) } : { ok: d15.data.api === 'directions15', note: `${d15.data.api} · ${d15.data.durationMin}분` });
}
if (tools.includes('place_search')) {
  const p = await call('place_search', { query: '서울시청', display: 3 });
  step('장소 이름 검색', p.isError ? { ok: false, note: p.text.slice(0, 160) } : { ok: p.data.count > 0, note: `${p.data.count}곳 · 좌표 범위 ${p.data.places.every((x) => x.lat > 33 && x.lat < 39 && x.lng > 124 && x.lng < 132) ? '정상' : '이상'}` });
}
if (tools.includes('map_route_links')) {
  const l = await call('map_route_links', { origin: { lat: 37.5663, lng: 126.9779, name: '출발' }, destination: { lat: 37.4979, lng: 127.0276, name: '도착' } });
  step('길찾기 링크', l.isError ? { ok: false, note: l.text.slice(0, 120) } : { ok: true, note: 'nmap:// · 웹 링크 3종', links: l.data.links });
}
if (tools.includes('plan_departure')) {
  if (!eventWithPlace) step('묶음 기능', { skip: true, note: '30일 안에 장소 있는 시각 일정이 없어' });
  else {
    const p = await call('plan_departure', { eventId: eventWithPlace.eventId, date: eventWithPlace.start.slice(0, 10), ...(env.NAVER_MCP_HOME ? {} : { origin: '37.5663,126.9779' }) });
    step('묶음 기능 1회', p.isError ? { ok: false, note: p.text.slice(0, 120) } : { ok: true, note: `${p.data.status}${p.data.drive ? ` · 자동차 ${p.data.drive.durationMin}분` : ''}` });
  }
}

await client.close();
mkdirSync(path.join(ROOT, 'measure-out'), { recursive: true });
const file = path.join(ROOT, 'measure-out', `measure-${out.at.replace(/[:.]/g, '-')}.json`);
writeFileSync(file, JSON.stringify(out, null, 2));
console.log(`결과: ${path.relative(ROOT, file)} (git에 올라가지 않음)`);
