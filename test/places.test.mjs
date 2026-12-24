// 자주 가는 곳을 대화로 등록 · 보기 · 수정 · 삭제하고, 근무 시간 일정은 회사에서 출발하는 것으로 본다
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startMaps, PLACES } from './fakes/maps.mjs';
import { startCalDAV } from './fakes/caldav.mjs';
import { calendars } from './fixtures.mjs';
import { connect, ics, KEYS, USER, PASS } from './helpers.mjs';
import { parseWorkHours, workHoursText } from '../dist/config.js';

const A = '가상시 테스트로 1';
const B = '가상시 예시길 22';
let maps;
let dav;
let dir;
let file;
const ev = (id, title, day, from, to, location) => [`${id}.ics`, ics(['BEGIN:VEVENT', `UID:${id}`, 'DTSTAMP:20261201T000000Z', `DTSTART;TZID=Asia/Seoul:${day}T${from}00`, `DTEND;TZID=Asia/Seoul:${day}T${to}00`, `SUMMARY:${title}`, ...(location ? [`LOCATION:${location}`] : []), 'END:VEVENT'])];
before(async () => {
  PLACES['가상시 넓은구'] = { lat: 37.6, lng: 127.1, road: '가상시 넓은구' };
  maps = await startMaps(KEYS);
  const cals = calendars();
  // 2027-04-07은 수요일, 04-10은 토요일
  Object.assign(cals[0].items, Object.fromEntries([
    ev('w1', '점심 약속', '20270407', '1200', '1300', '모의 국수 가상점 2층'),
    ev('w2', '저녁 모임', '20270407', '1900', '2000', A),
    ev('w3', '이른 외부 회의', '20270408', '0910', '1000', B),
    ev('w4', '회사 회의', '20270409', '1000', '1100', '회사 (대회의실)'),
    ev('w5', '토요일 점심', '20270410', '1200', '1300', A),
    ev('w6', '퇴근 뒤 약속', '20270412', '1800', '1900', B),
    ev('w7', '회사 앞 카페', '20270413', '1200', '1300', '회사 앞 카페'),
  ]));
  dav = await startCalDAV({ user: USER, password: PASS, calendars: cals });
});
after(async () => { await maps.close(); await dav.close(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'naver-mcp-place-'));
  file = path.join(dir, 'sub', 'places.json');
});

const env = (extra = {}) => ({
  NAVER_MAPS_CLIENT_ID: KEYS.keyId, NAVER_MAPS_CLIENT_SECRET: KEYS.key, NAVER_MCP_MAPS_BASE: maps.url,
  NAVER_ID: USER, NAVER_APP_PASSWORD: PASS, NAVER_MCP_MAIL: 'off', NAVER_MCP_CALDAV_URL: dav.url,
  NAVER_MCP_PLACES_FILE: file, ...extra,
});
const using = async (extra, fn) => { const s = await connect(env(extra)); try { await fn(s); } finally { await s.close(); } };
const stored = () => JSON.parse(readFileSync(file, 'utf8'));

test('등록 → 바로 이름으로 길찾기 · 파일에는 이름과 주소만', () => using({}, async (s) => {
  const r = await s.call('place_save', { name: ' 회사 ', address: `${A} 3층` });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.data.status, 'ADDED');
  assert.equal(r.data.naverAddress, '가상시 가상구 테스트로 1');
  assert.deepEqual(stored(), { places: [{ name: '회사', address: `${A} 3층` }] });
  assert.ok(!/37\.5|127/.test(readFileSync(file, 'utf8')), '좌표를 저장하지 않음');
  assert.deepEqual(readdirSync(path.dirname(file)), ['places.json'], '임시 파일이 남지 않음');
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  await s.call('place_save', { name: '집', address: B });
  const route = await s.call('map_driving_route', { origin: '집', destination: '회사' });
  assert.equal(route.data.destination.place, '회사');
  const list = await s.call('place_list');
  assert.deepEqual(list.data.places.map((p) => [p.name, p.from]), [['회사', '대화'], ['집', '대화']]);
  assert.equal(list.data.origin, '「집」');
}));

test('찾지 못한 주소 · 넓은 주소 · 좌표 · 여러 곳은 등록하지 않음', () => using({}, async (s) => {
  assert.match((await s.call('place_save', { name: '회사', address: '어디인지 모를 곳' })).text, /찾지 못해 등록하지 않았어요/);
  assert.match((await s.call('place_save', { name: '회사', address: '가상시 넓은구' })).text, /번지까지/);
  assert.match((await s.call('place_save', { name: '회사', address: '37.5,127.0' })).text, /좌표는 저장하지 않아요/);
  assert.match((await s.call('place_save', { name: '회사' })).text, /주소를 넣어/);
  assert.match((await s.call('place_save', { name: '37.5,127.0', address: A })).text, /이름은/);
  PLACES['테스트로 1'] = { many: [PLACES[A], PLACES[B]] };
  const r = await s.call('place_save', { name: '회사', address: '테스트로 1' });
  assert.equal(r.data.status, 'AMBIGUOUS');
  assert.equal(r.data.candidates.length, 2);
  assert.ok(!existsSync(file), '아무것도 저장하지 않음');
}));

test('수정 — 주소는 확인받은 뒤에만 바꾸고 이름도 바꿀 수 있음', () => using({}, async (s) => {
  await s.call('place_save', { name: '회사', address: A });
  const no = await s.call('place_save', { name: '회 사', address: B });
  assert.deepEqual([no.data.saved, no.data.status, no.data.current], [false, 'EXISTS', A]);
  assert.equal(stored().places[0].address, A);
  assert.equal((await s.call('place_save', { name: '회사', address: B, replace: true })).data.status, 'UPDATED');
  assert.deepEqual(stored().places, [{ name: '회사', address: B }]);
  await s.call('place_save', { name: '학원', address: A });
  assert.match((await s.call('place_save', { name: '회사', newName: '학원' })).text, /이미 등록된 이름/);
  await s.call('place_save', { name: '회사', newName: '본사' });
  assert.deepEqual(stored().places.map((p) => p.name), ['본사', '학원']);
  assert.match((await s.call('place_save', { name: '없는 곳', newName: '새 이름' })).text, /NOT_FOUND/);
}));

test('삭제 — 확인 전에는 그대로, 확인 뒤에만 삭제', () => using({}, async (s) => {
  await s.call('place_save', { name: '회사', address: A });
  const ask = await s.call('place_delete', { name: '회사' });
  assert.deepEqual([ask.data.deleted, ask.data.status, ask.data.place.address], [false, 'CONFIRM', A]);
  assert.equal(stored().places.length, 1);
  assert.equal((await s.call('place_delete', { name: '회사', confirm: true })).data.deleted, true);
  assert.deepEqual(stored().places, []);
  assert.match((await s.call('place_delete', { name: '회사', confirm: true })).text, /NOT_FOUND/);
}));

test('설정 칸에 적은 곳도 그대로 — 이름이 같으면 대화로 등록한 쪽', () => using({ NAVER_MCP_PLACES: `회사=${A}; 학원=${A}` }, async (s) => {
  assert.deepEqual((await s.call('place_list')).data.places.map((p) => p.from), ['설정', '설정']);
  assert.match((await s.call('place_delete', { name: '학원', confirm: true })).text, /확장 설정에 적은 곳/);
  assert.equal((await s.call('place_save', { name: '회사', address: B })).data.status, 'EXISTS');
  await s.call('place_save', { name: '회사', address: B, replace: true });
  assert.equal((await s.call('map_driving_route', { origin: '학원', destination: '회사' })).data.destination.lat, 37.55);
  const del = await s.call('place_delete', { name: '회사', confirm: true });
  assert.equal(del.data.remaining.address, A);
  assert.equal((await s.call('place_list')).data.count, 2);
}));

test('읽지 못한 파일은 덮어쓰지 않고 알려 줌 · 설정에 적은 곳은 계속 씀', async () => {
  writeFileSync(path.join(dir, 'bad.json'), '{ 깨진 파일');
  await using({ NAVER_MCP_PLACES_FILE: path.join(dir, 'bad.json'), NAVER_MCP_PLACES: `회사=${A}; 집=${B}` }, async (s) => {
    assert.match((await s.call('place_save', { name: '학원', address: A })).text, /PLACES_FILE/);
    assert.equal(readFileSync(path.join(dir, 'bad.json'), 'utf8'), '{ 깨진 파일');
    assert.equal((await s.call('map_driving_route', { origin: '집', destination: '회사' })).isError, false);
    assert.match((await s.call('naver_mcp_check')).text, /자주 가는 곳\s+확인 필요\s+저장해 둔/);
  });
});

test('다른 창에서 등록해도 바로 보임', () => using({}, (s) => using({}, async (other) => {
  await s.call('place_save', { name: '회사', address: A });
  await other.call('place_save', { name: '집', address: B });
  assert.deepEqual((await s.call('place_list')).data.places.map((p) => p.name), ['회사', '집']);
})));

test('일정 장소에 등록한 이름이 있으면 그 주소로 · 이름 일부만 같으면 쓰지 않음', () => using({ NAVER_MCP_HOME: B }, async (s) => {
  await s.call('place_save', { name: '회사', address: A });
  const before = await s.call('plan_day', { date: '2027-04-07' });
  assert.equal(before.data.unplaced[0].title, '점심 약속');
  await s.call('place_save', { name: '모의국수 가상점', address: A });
  const r = await s.call('plan_day', { date: '2027-04-07' });
  assert.deepEqual(r.data.unplaced, []);
  assert.equal(r.data.legs[0].to.location.place, '모의국수 가상점');
  assert.equal(r.data.legs[0].to.location.input, '모의 국수 가상점 2층');
  assert.equal(r.data.legs[0].from, '출발지', '근무 시간을 정하지 않으면 지금처럼');
  assert.equal(r.data.originBasis, undefined);
  assert.equal((await s.call('plan_day', { date: '2027-04-13' })).data.status, 'NO_PLACES', '「회사 앞 카페」는 회사가 아님');
  const one = await s.call('plan_departure', { eventId: 'cal-personal/w4.ics' });
  assert.equal(one.data.destination.place, '회사');
}));

test('근무 시간 — 그 시간 일정은 회사에서, 나머지는 평소 출발지에서', () => using({ NAVER_MCP_HOME: '37.6,127.06', NAVER_MCP_WORK_HOURS: '평일 9:00-18:00' }, async (s) => {
  const none = await s.call('plan_departure', { eventId: 'cal-personal/w3.ics' });
  assert.match(none.data.originBasis, /등록돼 있지 않아/);
  await s.call('place_save', { name: '회사', address: A });
  await s.call('place_save', { name: '모의 국수 가상점', address: B });
  const day = await s.call('plan_day', { date: '2027-04-07' });
  assert.equal(day.data.origin.place, '회사');
  assert.equal(day.data.legs[0].from, '회사');
  assert.equal(day.data.legs[0].leaveBy, '2027-04-07T11:25:00+09:00');
  assert.match(day.data.originBasis, /「회사」에서 출발/);
  assert.deepEqual(Object.keys(day.data.legs[0].drive), ['durationMin', 'distanceKm', 'tollFare', 'slowRoads']);
  assert.equal(day.data.legs[1].from, '점심 약속');
  assert.equal((await s.call('plan_day', { date: '2027-04-07', origin: B })).data.origin.lat, 37.55, '출발지를 말하면 그곳');
  const from = async (id) => (await s.call('plan_departure', { eventId: `cal-personal/${id}.ics` })).data;
  assert.equal((await from('w1')).origin.place, '회사');
  assert.equal((await from('w3')).origin.lat, 37.6, '근무 시작 전에 나서야 하면 평소 출발지');
  assert.equal((await from('w4')).origin.lat, 37.6, '회사에서 열리는 일정');
  assert.equal((await from('w5')).origin.lat, 37.6, '토요일');
  assert.equal((await from('w6')).origin.lat, 37.6, '끝나는 시각에 시작하면 근무 시간이 아님');
  const text = (await s.call('naver_mcp_check')).text;
  assert.match(text, /근무 시간\s+정상\s+평일 09:00~18:00 일정은 회사에서 출발해요/);
  assert.ok(!text.includes('테스트로'));
}));

test('출발지 설정이 없으면 「집」으로 등록한 곳에서', () => using({}, async (s) => {
  assert.match((await s.call('plan_day', { date: '2027-04-10' })).text, /출발지가 없어요/);
  await s.call('place_save', { name: '집', address: B });
  assert.equal((await s.call('plan_day', { date: '2027-04-10' })).data.origin.place, '집');
  PLACES['서울특별시 중구 세종대로 110'] = PLACES[A]; // 연결 점검이 찾아보는 주소
  assert.match((await s.call('naver_mcp_check')).text, /출발 시각\s+정상/);
}));

test('근무 시간 읽기', () => {
  const t = (s) => { const { work, error } = parseWorkHours(s); return error ? 'error' : work && workHoursText(work); };
  assert.equal(t(null), null);
  assert.equal(t('09:00-18:00'), '평일 09:00~18:00');
  assert.equal(t('평일 9시~18시'), '평일 09:00~18:00');
  assert.equal(t('월-금 09:30 - 18:30'), '평일 09:30~18:30');
  assert.equal(t('월요일~토요일 9-13'), '월, 화, 수, 목, 금, 토 09:00~13:00');
  assert.equal(t('월, 수, 금 10:00~17:00'), '월, 수, 금 10:00~17:00');
  assert.equal(t('매일 0-24'), '매일 00:00~24:00');
  for (const bad of ['아침부터 저녁까지', '평일', '평일 18:00-09:00', '평일 09:70-18:00', '평일 9-25', '휴일 9-18']) assert.equal(t(bad), 'error', bad);
});
