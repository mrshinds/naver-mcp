import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMaps } from './fakes/maps.mjs';
import { connect, KEYS } from './helpers.mjs';

let maps;
before(async () => { maps = await startMaps(KEYS); });
after(async () => { await maps.close(); });

const env = (extra = {}) => ({
  NAVER_MAPS_CLIENT_ID: KEYS.keyId, NAVER_MAPS_CLIENT_SECRET: KEYS.key,
  NAVER_API_HUB_CLIENT_ID: KEYS.hubId, NAVER_API_HUB_CLIENT_SECRET: KEYS.hubKey,
  NAVER_MCP_MAPS_BASE: maps.url, NAVER_MCP_API_HUB_BASE: maps.url,
  ...extra,
});

test('주소 → 좌표 · 좌표 → 주소', async () => {
  const s = await connect(env());
  try {
    const g = await s.call('map_geocode', { address: '가상시 테스트로 1' });
    assert.equal(g.isError, false, g.text);
    assert.equal(g.data.results[0].lat, 37.5);
    assert.equal(g.data.results[0].lng, 127.0);
    const none = await s.call('map_geocode', { address: '없는 주소' });
    assert.equal(none.data.count, 0);
    const r = await s.call('map_reverse_geocode', { lat: 37.5, lng: 127.0 });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.data.road, '가상시 가상구 테스트로 1');
    assert.equal(r.data.jibun, '가상시 가상구 모의동 10-3');
    assert.equal(r.data.building, '시험빌딩');
  } finally { await s.close(); }
});

test('자동차 길 — 경유지 5곳 이하 Directions 5, 6곳 이상 Directions 15', async () => {
  const s = await connect(env());
  try {
    const r = await s.call('map_driving_route', { origin: '가상시 예시길 22', destination: '가상시 테스트로 1' });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.data.api, 'directions5');
    assert.equal(r.data.durationMin, 25);
    assert.ok(r.data.links.car.app.startsWith('nmap://route/car?'));
    assert.equal(maps.state.log.at(-1).path, '/map-direction/v1/driving');
    const five = Array.from({ length: 5 }, (_, i) => ({ lat: 37.5 + i / 100, lng: 127.01 }));
    const r5 = await s.call('map_driving_route', { origin: '가상시 예시길 22', destination: '가상시 테스트로 1', waypoints: five });
    assert.equal(r5.data.api, 'directions5');
    const six = [...five, { lat: 37.56, lng: 127.02 }];
    const r6 = await s.call('map_driving_route', { origin: '가상시 예시길 22', destination: '가상시 테스트로 1', waypoints: six });
    assert.equal(r6.data.api, 'directions15');
    assert.equal(maps.state.log.at(-1).path, '/map-direction-15/v1/driving');
    assert.equal(maps.state.log.at(-1).params.waypoints.split('|').length, 6);
    const same = await s.call('map_driving_route', { origin: '37.5,127.0', destination: '가상시 테스트로 1' });
    assert.match(same.text, /NO_ROUTE/);
    const lost = await s.call('map_driving_route', { origin: '어디인지 모를 곳', destination: '가상시 테스트로 1' });
    assert.match(lost.text, /PLACE_NOT_FOUND/);
  } finally { await s.close(); }
});

test('장소 이름 검색 — 태그 지움 · 좌표 변환', async () => {
  const s = await connect(env());
  try {
    const r = await s.call('place_search', { query: '모의 카페' });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.data.places[0].name, '모의 카페 본점');
    assert.equal(r.data.places[0].lat, 37.52);
    assert.equal(r.data.places[0].lng, 127.02);
  } finally { await s.close(); }
});

test('길찾기 링크 — 자동차 · 대중교통 · 도보 · 웹', async () => {
  const s = await connect(env());
  try {
    const r = await s.call('map_route_links', { origin: { lat: 37.55, lng: 127.05, name: '출발 가상' }, destination: '모의 카페 본점' });
    assert.equal(r.isError, false, r.text);
    const { car, transit, walk } = r.data.links;
    assert.ok(car.app.startsWith('nmap://route/car?slat=37.55&slng=127.05&sname='));
    assert.ok(transit.app.startsWith('nmap://route/public?'));
    assert.ok(walk.app.startsWith('nmap://route/walk?'));
    assert.match(car.app, /appname=io\.github\.mrshinds\.naver-mcp$/);
    assert.match(car.app, /dlat=37\.52&dlng=127\.02/);
    assert.ok(transit.web.startsWith('https://map.naver.com/p/directions/'));
    assert.ok(transit.web.endsWith('/-/transit'));
    const noOrigin = await s.call('map_route_links', { destination: { lat: 37.5, lng: 127 } });
    assert.ok(!noOrigin.data.links.car.app.includes('slat='));
  } finally { await s.close(); }
});

test('길찾기 링크 이름 — 일정 원문 대신 찾아낸 주소 · 원문은 input에', async () => {
  const s = await connect(env());
  try {
    const raw = '04512 가상시 테스트로 1, 2층';
    const r = await s.call('map_route_links', { destination: raw });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.data.destination.input, raw);
    const dname = new URL(r.data.links.car.app.replace('nmap://', 'http://x/')).searchParams.get('dname');
    assert.equal(dname, '가상시 가상구 테스트로 1');
    assert.ok(!r.data.links.car.web.includes(encodeURIComponent('2층')));
  } finally { await s.close(); }
});

test('자동차 앱 링크 — 경유지 6곳 이상이면 앞 5곳만 · 안내 붙음', async () => {
  const s = await connect(env());
  try {
    const via = Array.from({ length: 6 }, (_, i) => ({ lat: 37.5 + i / 100, lng: 127 + i / 100, name: `경유 ${i + 1}` }));
    const r = await s.call('map_route_links', { destination: { lat: 37.6, lng: 127.1 }, waypoints: via });
    assert.equal(r.isError, false, r.text);
    const car = r.data.links.car;
    assert.ok(car.app.includes('v5lat='));
    assert.ok(!car.app.includes('v6lat='));
    assert.match(car.note, /6곳 중 앞 5곳/);
    const five = await s.call('map_route_links', { destination: { lat: 37.6, lng: 127.1 }, waypoints: via.slice(0, 5) });
    assert.equal(five.data.links.car.note, undefined);
  } finally { await s.close(); }
});

test('열쇠가 틀리면 인증 실패 문구 · 열쇠 값은 오류문에 없음', async () => {
  const s = await connect(env({ NAVER_MAPS_CLIENT_SECRET: 'wrong-maps-secret' }));
  try {
    const r = await s.call('map_geocode', { address: '가상시 테스트로 1' });
    assert.match(r.text, /NAVER_AUTH/);
    assert.ok(!r.text.includes('wrong-maps-secret'));
  } finally { await s.close(); }
});
