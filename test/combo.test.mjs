import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startCalDAV } from './fakes/caldav.mjs';
import { startMaps } from './fakes/maps.mjs';
import { calendars } from './fixtures.mjs';
import { connect, USER, PASS, KEYS } from './helpers.mjs';

let dav;
let maps;
before(async () => { dav = await startCalDAV({ user: USER, password: PASS, calendars: calendars() }); maps = await startMaps(KEYS); });
after(async () => { await dav.close(); await maps.close(); });

const env = (extra = {}) => ({
  NAVER_ID: USER, NAVER_APP_PASSWORD: PASS, NAVER_MCP_MAIL: 'off', NAVER_MCP_CALDAV_URL: dav.url,
  NAVER_MAPS_CLIENT_ID: KEYS.keyId, NAVER_MAPS_CLIENT_SECRET: KEYS.key, NAVER_MCP_MAPS_BASE: maps.url,
  NAVER_API_HUB_CLIENT_ID: KEYS.hubId, NAVER_API_HUB_CLIENT_SECRET: KEYS.hubKey, NAVER_MCP_API_HUB_BASE: maps.url,
  NAVER_MCP_HOME: '가상시 예시길 22',
  ...extra,
});

test('일정 → 이동 시간 → 출발 시각', async () => {
  const s = await connect(env());
  try {
    const r = await s.call('plan_departure', { eventId: 'cal-personal/single.ics' });
    assert.equal(r.isError, false, r.text);
    // 10:00 시작 - 자동차 25분 - 여유 10분 = 09:25
    assert.equal(r.data.leaveBy, '2026-12-20T09:25:00+09:00');
    assert.match(r.data.message, /^09:25에는 나서야 해/);
    assert.equal(r.data.drive.durationMin, 25);
    assert.equal(r.data.destination.lat, 37.5);
    assert.ok(r.data.links.car.app && r.data.links.transit.app && r.data.links.walk.app);
    const b = await s.call('plan_departure', { eventId: 'cal-personal/single.ics', bufferMin: 0, origin: { lat: 37.55, lng: 127.05 } });
    assert.equal(b.data.leaveBy, '2026-12-20T09:35:00+09:00');
  } finally { await s.close(); }
});

test('장소가 비었거나 못 찾으면 추측하지 않음', async () => {
  const s = await connect(env());
  try {
    const empty = await s.call('plan_departure', { eventId: 'cal-personal/noloc.ics' });
    assert.equal(empty.isError, false, empty.text);
    assert.equal(empty.data.status, 'PLACE_NOT_FOUND');
    assert.match(empty.data.message, /^장소를 찾지 못했어/);
    assert.equal(empty.data.leaveBy, undefined);
    const unknown = await s.call('plan_departure', { eventId: 'cal-personal/unknown.ics' });
    assert.equal(unknown.data.status, 'PLACE_NOT_FOUND');
    assert.equal(unknown.data.leaveBy, undefined);
  } finally { await s.close(); }
});

test('주소가 아닌 장소 이름은 장소 검색으로 찾음 · 종일 일정은 출발 시각 없이', async () => {
  const s = await connect(env());
  try {
    const cafe = await s.call('plan_departure', { eventId: 'cal-personal/cafe.ics' });
    assert.equal(cafe.data.status === 'OK' || cafe.data.status === 'ALREADY_LATE', true, cafe.text);
    assert.equal(cafe.data.destination.lat, 37.52);
    assert.equal(cafe.data.leaveBy, '2026-12-23T18:25:00+09:00');
    const allDay = await s.call('plan_departure', { eventId: 'cal-personal/allday.ics', date: '2026-12-24' });
    assert.equal(allDay.data.status, 'ALL_DAY');
    assert.equal(allDay.data.leaveBy, undefined);
  } finally { await s.close(); }
});

test('장소 검색 열쇠가 없으면 이름 장소는 못 찾음(추측 없음)', async () => {
  const s = await connect(env({ NAVER_API_HUB_CLIENT_ID: '', NAVER_API_HUB_CLIENT_SECRET: '' }));
  try {
    const cafe = await s.call('plan_departure', { eventId: 'cal-personal/cafe.ics' });
    assert.equal(cafe.data.status, 'PLACE_NOT_FOUND');
  } finally { await s.close(); }
});

test('출발지가 없으면 알려 줌', async () => {
  const s = await connect(env({ NAVER_MCP_HOME: '' }));
  try {
    const r = await s.call('plan_departure', { eventId: 'cal-personal/single.ics' });
    assert.equal(r.isError, true);
    assert.match(r.text, /NAVER_MCP_HOME/);
  } finally { await s.close(); }
});
