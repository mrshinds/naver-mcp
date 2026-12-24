// 길 비교 · 지도 창 · 가게 이름 링크 · 하루 동선
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startMaps } from './fakes/maps.mjs';
import { startCalDAV } from './fakes/caldav.mjs';
import { calendars } from './fixtures.mjs';
import { connect, ics, KEYS, ROOT, USER, PASS } from './helpers.mjs';
import { openCommand } from '../dist/map/open.js';
import { parseCar } from '../dist/config.js';

let maps;
let dav;
const DAY = '2027-03-10';
const ev = (id, title, from, to, location) => [`${id}.ics`, ics(['BEGIN:VEVENT', `UID:${id}`, 'DTSTAMP:20261201T000000Z', `DTSTART;TZID=Asia/Seoul:20270310T${from}00`, `DTEND;TZID=Asia/Seoul:20270310T${to}00`, `SUMMARY:${title}`, ...(location ? [`LOCATION:${location}`] : []), 'END:VEVENT'])];
before(async () => {
  maps = await startMaps(KEYS);
  const cals = calendars();
  Object.assign(cals[0].items, Object.fromEntries([
    ev('d1', '아침 회의', '1000', '1100', '가상시 테스트로 1'),
    ev('d2', '점심 약속', '1120', '1230', '가상시 예시길 22'), // 20분 비는데 25분 걸림
    ev('d3', '모의 카페에서 상담', '1300', '1330', '모의 카페'),
    ev('d4', '화상 회의', '1400', '1430', 'https://zoom.us/j/1'),
    ev('d5', '저녁 모임', '1800', '2000', '가상시 테스트로 1'),
  ]));
  dav = await startCalDAV({ user: USER, password: PASS, calendars: cals });
});
after(async () => { await maps.close(); await dav.close(); });

const env = (extra = {}) => ({ NAVER_MAPS_CLIENT_ID: KEYS.keyId, NAVER_MAPS_CLIENT_SECRET: KEYS.key, NAVER_MCP_MAPS_BASE: maps.url, ...extra });
const FROM = '가상시 예시길 22';
const TO = '가상시 테스트로 1';

test('길 비교 — 한 번 조회로 세 가지 · 빠른 길과 통행료 적은 길 · 내 차', async () => {
  const s = await connect(env({ NAVER_MCP_CAR_FUEL: '경유', NAVER_MCP_CAR_MILEAGE: '12.5', NAVER_MCP_CAR_LIGHT: 'true' }));
  try {
    const r = await s.call('map_compare_routes', { origin: FROM, destination: TO });
    assert.equal(r.isError, false, r.text);
    const q = maps.state.log.at(-1).params;
    assert.equal(q.option, 'trafast:traoptimal:traavoidtoll');
    assert.deepEqual([q.cartype, q.fueltype, q.mileage], ['6', 'diesel', '12.5']);
    assert.deepEqual(r.data.routes.map((x) => [x.option, x.durationMin, x.tollFare]), [['trafast', 25, 1900], ['traoptimal', 25, 1900], ['traavoidtoll', 37, 0]]);
    assert.equal(r.data.routes[1].sameAs, 'trafast');
    assert.equal(r.data.fastest, 'trafast');
    assert.equal(r.data.lowestToll, 'traavoidtoll');
    assert.equal(r.data.fuelBasis, '경유 · 12.5km/L');
    assert.deepEqual(r.data.routes[0].slowRoads, [{ name: '가상로', distanceKm: 1.5, state: '서행' }, { name: '예시길', distanceKm: 0.9, state: '혼잡' }]);
    const { version } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.ok((await s.call('naver_mcp_check')).text.trim().endsWith(`naver-mcp ${version}`), '연결 점검 끝에 버전이 나와야 함');
  } finally { await s.close(); }
});

test('내 차 — 단위가 붙어도 읽고, 모르는 값은 확인 필요', async () => {
  assert.deepEqual(parseCar('경유', '12.5 km/L', false), { car: { fuel: 'diesel', mileage: 12.5, light: false }, errors: 0 });
  assert.equal(parseCar('등유', '많이', false).errors, 2);
  assert.deepEqual(parseCar(null, null, false).car, { fuel: null, mileage: null, light: false });
  const s = await connect(env({ NAVER_MCP_CAR_FUEL: '전기' }));
  try {
    const r = await s.call('map_driving_route', { origin: FROM, destination: TO });
    assert.equal(r.data.fuelPrice, null);
    assert.equal(maps.state.log.at(-1).params.fueltype, undefined);
  } finally { await s.close(); }
  const b = await connect(env({ NAVER_MCP_CAR_FUEL: '등유' }));
  try { assert.match((await b.call('naver_mcp_check')).text, /내 차\s+확인 필요/); } finally { await b.close(); }
});

test('가게 이름 링크 · 내비 · 자전거', async () => {
  const s = await connect(env());
  try {
    const n = maps.state.log.length;
    const r = await s.call('map_search_link', { name: '모의 카페 & 책방' });
    assert.equal(r.data.links.app, `nmap://search?query=${encodeURIComponent('모의 카페 & 책방')}&appname=io.github.mrshinds.naver-mcp`);
    assert.equal(r.data.links.web, `https://map.naver.com/p/search/${encodeURIComponent('모의 카페 & 책방')}`);
    assert.equal(maps.state.log.length, n, '검색 API를 부르지 않아야 함');
    const l = (await s.call('map_route_links', { origin: FROM, destination: TO })).data.links;
    assert.match(l.bicycle.app, /^nmap:\/\/route\/bicycle\?slat=/);
    assert.match(l.navigation.app, /^nmap:\/\/navigation\?dlat=/);
  } finally { await s.close(); }
});

test('지도 창 열기 — 네이버 지도 주소만 · 셸을 거치지 않음', () => {
  for (const bad of ['https://example.com/p/', 'https://map.naver.com.example.com/p/', 'file:///etc/passwd', 'https://map.naver.com/p/a b', 'https://map.naver.com/p/"x']) assert.throws(() => openCommand(bad, 'win32'), /네이버 지도 주소만/);
  assert.deepEqual(openCommand('https://map.naver.com/p/search/a', 'win32').args, ['url.dll,FileProtocolHandler', 'https://map.naver.com/p/search/a']);
  assert.deepEqual(openCommand('https://map.naver.com/p/search/a', 'darwin'), { cmd: 'open', args: ['https://map.naver.com/p/search/a'] });
});

test('지도 창 열기 — 컴퓨터의 브라우저에 연다', { skip: process.platform === 'win32' ? '가짜 프로그램이 셸 스크립트라 건너뜀' : false }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'naver-mcp-open-'));
  const exe = path.join(root, 'System32/rundll32.exe');
  mkdirSync(path.dirname(exe), { recursive: true });
  writeFileSync(exe, `#!/bin/sh\nprintf '%s\\n' "$@" > '${root}/args.tmp'\nmv '${root}/args.tmp' '${root}/args.txt'\n`);
  chmodSync(exe, 0o755);
  const opts = { nodeArgs: ['--import', path.join(ROOT, 'test/fakes/as-platform.mjs')] };
  const s = await connect(env({ FAKE_PLATFORM: 'win32', SystemRoot: root }), opts);
  try {
    const r = await s.call('map_open', { destination: TO, mode: 'transit' });
    assert.equal(r.isError, false, r.text);
    for (let i = 0; i < 50 && !existsSync(`${root}/args.txt`); i++) await new Promise((x) => setTimeout(x, 50));
    const got = readFileSync(`${root}/args.txt`, 'utf8').trim().split('\n');
    assert.equal(got[1], r.data.url);
    assert.match(got[1], /^https:\/\/map\.naver\.com\/p\/directions\/-\/.+\/-\/transit$/);
    const via = await s.call('map_open', { origin: FROM, destination: TO, waypoints: [{ lat: 37.52, lng: 127.02 }, { lat: 37.53, lng: 127.03 }] });
    const parts = new URL(via.data.url).pathname.split('/');
    assert.equal(parts.length, 7);
    assert.equal(parts[5].split(':').length, 2);
    assert.match((await s.call('map_open', { destination: TO, mode: 'walk', waypoints: [FROM] })).text, /자동차 길에만/);
    assert.match((await s.call('map_open', { destination: TO, search: '카페' })).text, /하나만/);
    assert.match((await s.call('map_open', {})).text, /하나만/);
  } finally { await s.close(); }
  const off = await connect(env({ FAKE_PLATFORM: 'win32', SystemRoot: root, NAVER_MCP_OPEN_BROWSER: 'off' }), opts);
  try { assert.ok(!(await off.tools()).includes('map_open')); } finally { await off.close(); rmSync(root, { recursive: true, force: true }); }
});

test('하루 동선 — 모자란 구간 · 장소를 모르는 일정 · 온라인 · 돌아가는 길', async () => {
  const s = await connect(env({ NAVER_ID: USER, NAVER_APP_PASSWORD: PASS, NAVER_MCP_MAIL: 'off', NAVER_MCP_CALDAV_URL: dav.url, NAVER_MCP_HOME: FROM }));
  try {
    const r = await s.call('plan_day', { date: DAY, returnTo: FROM });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.data.status, 'SHORT');
    const legs = r.data.legs.filter((l) => ['아침 회의', '점심 약속', '저녁 모임'].includes(l.to.title));
    assert.deepEqual(legs.map((l) => l.status), ['OK', 'SHORT', 'OK']);
    assert.equal(legs[0].leaveBy, `${DAY}T09:25:00+09:00`);
    assert.match(legs[1].message, /5분 모자라요 \(이동 25분, 비는 시간 20분\)/);
    assert.equal(legs[2].from, '점심 약속');
    assert.equal(r.data.return.arriveBy, `${DAY}T20:25:00+09:00`);
    const un = Object.fromEntries(r.data.unplaced.map((u) => [u.title, u]));
    assert.match(un['모의 카페에서 상담'].search.app, /^nmap:\/\/search/);
    assert.equal(un['화상 회의'].online, true);
    // 주소를 알려 주면 그 일정까지 잇는다. 30분 비고 25분 걸려 여유가 5분
    const again = await s.call('plan_day', { date: DAY, places: [{ eventId: un['모의 카페에서 상담'].eventId, destination: { lat: 37.52, lng: 127.02 } }] });
    const cafe = again.data.legs.find((l) => l.to.title === '모의 카페에서 상담');
    assert.equal(cafe.status, 'TIGHT');
    assert.match(cafe.message, /여유가 5분뿐/);
    assert.deepEqual(Object.keys(r.data.links), ['car']);
    const key = r.data.legs[0].to.eventId.split('/')[0];
    const one = await s.call('plan_day', { date: DAY, calendars: [key, key] });
    assert.deepEqual(one.data.legs.map((l) => l.to.title), ['아침 회의', '점심 약속', '저녁 모임'], '같은 캘린더를 두 번 넣어도 한 번만');
    const none = await s.call('plan_day', { date: '2027-03-11' });
    assert.equal(none.isError, false, none.text);
  } finally { await s.close(); }
});
