import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startCalDAV } from './fakes/caldav.mjs';
import { startMaps } from './fakes/maps.mjs';
import { calendars } from './fixtures.mjs';
import { connect, ics, USER, PASS, KEYS } from './helpers.mjs';

let dav;
let maps;
// 시험 날짜가 지나도 깨지지 않게: 고정 일정은 date를 넣어 부르고, date 없이 부르는 시험은 열흘 뒤 일정을 만들어 쓴다
const soon = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
const withSoon = () => {
  const cals = calendars();
  cals[0].items['soon.ics'] = ics(['BEGIN:VEVENT', 'UID:soon-1', 'DTSTAMP:20261201T000000Z', `DTSTART:${soon.replace(/-/g, '')}T010000Z`, `DTEND:${soon.replace(/-/g, '')}T020000Z`, 'SUMMARY:다가올 회의', 'LOCATION:가상시 테스트로 1', 'END:VEVENT']);
  return cals;
};
before(async () => { dav = await startCalDAV({ user: USER, password: PASS, calendars: withSoon() }); maps = await startMaps(KEYS); });
after(async () => { await dav.close(); await maps.close(); });

const env = (extra = {}) => ({
  NAVER_ID: USER, NAVER_APP_PASSWORD: PASS, NAVER_MCP_MAIL: 'off', NAVER_MCP_CALDAV_URL: dav.url,
  NAVER_MAPS_CLIENT_ID: KEYS.keyId, NAVER_MAPS_CLIENT_SECRET: KEYS.key, NAVER_MCP_MAPS_BASE: maps.url,
  NAVER_MCP_HOME: '가상시 예시길 22',
  ...extra,
});

test('일정 → 이동 시간 → 출발 시각', async () => {
  const s = await connect(env());
  try {
    const r = await s.call('plan_departure', { eventId: 'cal-personal/single.ics', date: '2026-12-20' });
    assert.equal(r.isError, false, r.text);
    // 10:00 시작 - 자동차 25분 - 여유 10분 = 09:25
    assert.equal(r.data.leaveBy, '2026-12-20T09:25:00+09:00');
    assert.match(r.data.message, /^09:25에는 나서야 해요/);
    assert.equal(r.data.drive.durationMin, 25);
    assert.equal(r.data.destination.lat, 37.5);
    assert.ok(r.data.links.car.app && r.data.links.transit.app && r.data.links.walk.app);
    const b = await s.call('plan_departure', { eventId: 'cal-personal/single.ics', date: '2026-12-20', bufferMin: 0, origin: { lat: 37.55, lng: 127.05 } });
    assert.equal(b.data.leaveBy, '2026-12-20T09:35:00+09:00');
  } finally { await s.close(); }
});

test('걸리는 시간에 초가 붙어도 보여 준 분과 출발 시각이 맞음', async () => {
  const s = await connect(env());
  try {
    const r = await s.call('plan_departure', { eventId: 'cal-personal/single.ics', date: '2026-12-20', origin: { lat: 37.55, lng: 127.06 } });
    // 22분 24초 → 23분으로 올림. 10:00 - 23분 - 여유 10분 = 09:27
    assert.equal(r.data.drive.durationMin, 23);
    assert.equal(r.data.leaveBy, '2026-12-20T09:27:00+09:00');
    assert.match(r.data.message, /^09:27에는 나서야 해요 \(자동차로 약 23분, 여유 10분\)/);
  } finally { await s.close(); }
});

test('date를 비우면 다가올 일정으로 계산', async () => {
  const s = await connect(env());
  try {
    const r = await s.call('plan_departure', { eventId: 'cal-personal/soon.ics' });
    assert.equal(r.data.status, 'OK', r.text);
    assert.equal(r.data.leaveBy, `${soon}T09:25:00+09:00`);
  } finally { await s.close(); }
});

test('장소가 비었거나 못 찾으면 추측하지 않음', async () => {
  const s = await connect(env());
  try {
    const empty = await s.call('plan_departure', { eventId: 'cal-personal/noloc.ics', date: '2026-12-21' });
    assert.equal(empty.isError, false, empty.text);
    assert.equal(empty.data.status, 'PLACE_NOT_FOUND');
    assert.match(empty.data.message, /^장소를 찾지 못했어요/);
    assert.equal(empty.data.leaveBy, undefined);
    const unknown = await s.call('plan_departure', { eventId: 'cal-personal/unknown.ics', date: '2026-12-22' });
    assert.equal(unknown.data.status, 'PLACE_NOT_FOUND');
    assert.equal(unknown.data.leaveBy, undefined);
  } finally { await s.close(); }
});

test('종일 일정은 출발 시각 없이', async () => {
  const s = await connect(env());
  try {
    const allDay = await s.call('plan_departure', { eventId: 'cal-personal/allday.ics', date: '2026-12-24' });
    assert.equal(allDay.data.status, 'ALL_DAY');
    assert.equal(allDay.data.leaveBy, undefined);
  } finally { await s.close(); }
});

test('주소가 아닌 장소 이름은 못 찾음 · 예전 장소 검색 열쇠가 남아 있어도 검색 API를 부르지 않음', async () => {
  const s = await connect(env({ NAVER_API_HUB_CLIENT_ID: 'old-id', NAVER_API_HUB_CLIENT_SECRET: 'old-key', NAVER_MCP_API_HUB_BASE: maps.url }));
  try {
    const cafe = await s.call('plan_departure', { eventId: 'cal-personal/cafe.ics', date: '2026-12-23' });
    assert.equal(cafe.data.status, 'PLACE_NOT_FOUND');
    assert.match(cafe.data.message, /도로명 주소/);
    assert.match(cafe.data.next, /destination/);
    assert.ok(!maps.state.log.some((l) => l.path.startsWith('/search/')), '검색 API 호출 없음');
  } finally { await s.close(); }
});

test('출발지가 없으면 알려 줌', async () => {
  const s = await connect(env({ NAVER_MCP_HOME: '' }));
  try {
    const r = await s.call('plan_departure', { eventId: 'cal-personal/single.ics', date: '2026-12-20' });
    assert.equal(r.isError, true);
    assert.match(r.text, /출발지가 없어요/);
  } finally { await s.close(); }
});

test('도착지를 따로 주면 일정의 장소 대신 씀 · 일정은 그대로', async () => {
  const s = await connect(env());
  try {
    const r = await s.call('plan_departure', { eventId: 'cal-personal/cafe.ics', date: '2026-12-23', destination: '가상시 테스트로 1' });
    assert.equal(r.isError, false, r.text);
    // 19:00 - 25분 - 10분
    assert.equal(r.data.leaveBy, '2026-12-23T18:25:00+09:00');
    assert.equal(r.data.destination.lat, 37.5);
    assert.equal(r.data.event.location, '모의 카페 본점');
    assert.match(r.data.basis, /따로 받은 도착지/);
    const empty = await s.call('plan_departure', { eventId: 'cal-personal/noloc.ics', date: '2026-12-21', destination: '가상시 테스트로 1' });
    assert.equal(empty.data.leaveBy, '2026-12-21T13:25:00+09:00');
    const bad = await s.call('plan_departure', { eventId: 'cal-personal/cafe.ics', date: '2026-12-23', destination: '어디인지 모를 곳' });
    assert.match(bad.text, /PLACE_NOT_FOUND/);
    assert.ok(!dav.state.log.some((l) => l.method === 'PUT'), '일정을 고치지 않음');
  } finally { await s.close(); }
});

test('자주 가는 곳 — 이름 전체가 같을 때만 그 주소로 계산', async () => {
  const s = await connect(env({ NAVER_MCP_PLACES: '모의카페 본점 = 가상시 테스트로 1; 모의 = 가상시 예시길 22; 집=37.55,127.05' }));
  try {
    const r = await s.call('plan_departure', { eventId: 'cal-personal/cafe.ics', date: '2026-12-23', origin: '집' });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.data.destination.lat, 37.5, '띄어쓰기만 다른 이름은 같은 곳');
    assert.equal(r.data.destination.place, '모의카페 본점');
    assert.match(r.data.basis, /자주 가는 곳 「모의카페 본점」의 주소로 계산했어요/);
    assert.equal(r.data.origin.place, '집');
    const route = await s.call('map_driving_route', { origin: '집', destination: '모의 카페 본점' });
    assert.equal(route.isError, false, route.text);
    const links = await s.call('map_route_links', { destination: '모의 카페 본점' });
    assert.equal(links.isError, false, links.text);
  } finally { await s.close(); }
  const partial = await connect(env({ NAVER_MCP_PLACES: '모의 = 가상시 예시길 22; 본점=가상시 예시길 22' }));
  try {
    const r = await partial.call('plan_departure', { eventId: 'cal-personal/cafe.ics', date: '2026-12-23' });
    assert.equal(r.data.status, 'PLACE_NOT_FOUND', '이름 일부만 같으면 쓰지 않음');
  } finally { await partial.close(); }
});

test('자주 가는 곳 — 연결 점검은 주소를 보여 주지 않고, 못 찾은 이름과 읽지 못한 항목을 알려 줌', async () => {
  const check = async (places) => {
    const s = await connect(env({ NAVER_MCP_PLACES: places }));
    try { return (await s.call('naver_mcp_check')).text; } finally { await s.close(); }
  };
  const good = await check('회사=가상시 테스트로 1');
  assert.match(good, /^자주 가는 곳\s+정상\s+1곳의 주소를 찾았어요/m);
  assert.ok(!good.includes('테스트로'));
  const bad = await check('회사=어디인지 모를 곳; 학원=가상시 테스트로 1; 주소만 적음');
  assert.match(bad, /^자주 가는 곳\s+확인 필요\s+주소를 찾지 못한 곳: 회사 · 읽지 못한 항목 1개/m);
  assert.ok(!bad.includes('모를 곳'));
});
