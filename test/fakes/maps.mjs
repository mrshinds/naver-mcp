// 가짜 네이버 클라우드 Maps + NAVER API HUB 서버 (시험 전용 · 지어낸 장소만)
import http from 'node:http';

// 지어낸 장소: 이름/주소 → 좌표
export const PLACES = {
  '가상시 테스트로 1': { lat: 37.5, lng: 127.0, road: '가상시 가상구 테스트로 1' },
  '가상시 예시길 22': { lat: 37.55, lng: 127.05, road: '가상시 예시구 예시길 22' },
  '모의 카페 본점': { lat: 37.52, lng: 127.02, road: '가상시 가상구 모의로 7', hub: true },
};

export function startMaps({ keyId, key, hubId, hubKey }) {
  const state = { log: [] };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    state.log.push({ path: u.pathname, params: Object.fromEntries(u.searchParams) });
    const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

    if (u.pathname.startsWith('/search/')) {
      if (req.headers['x-ncp-apigw-api-key-id'] !== hubId || req.headers['x-ncp-apigw-api-key'] !== hubKey) return json(401, { errorCode: '024', errorMessage: 'auth' });
      const q = u.searchParams.get('query') || '';
      const items = Object.entries(PLACES).filter(([n, p]) => p.hub && n.includes(q.replace(/\s+/g, ' ').trim()))
        .map(([n, p]) => ({ title: `<b>${n}</b>`, link: '', category: '카페,디저트>카페', description: '', telephone: '', address: '가상시 가상구 모의동 7', roadAddress: p.road, mapx: String(Math.round(p.lng * 1e7)), mapy: String(Math.round(p.lat * 1e7)) }));
      return json(200, { lastBuildDate: 'x', total: items.length, start: 1, display: items.length, items: items.slice(0, Number(u.searchParams.get('display') || 1)) });
    }

    if (req.headers['x-ncp-apigw-api-key-id'] !== keyId || req.headers['x-ncp-apigw-api-key'] !== key) return json(401, { error: { errorCode: '200', message: 'Authentication Failed' } });

    if (u.pathname === '/map-geocode/v2/geocode') {
      const q = u.searchParams.get('query');
      const p = PLACES[q];
      const list = p?.many ?? (p && !p.hub ? [p] : []); // many: 비슷한 주소가 여러 곳인 경우
      const addresses = list.map((x) => ({ roadAddress: x.road, jibunAddress: x.road.replace('로', '동'), englishAddress: '', x: String(x.lng), y: String(x.lat), distance: 0 }));
      return json(200, { status: 'OK', meta: { totalCount: addresses.length }, addresses, errorMessage: '' });
    }
    if (u.pathname === '/map-reversegeocode/v2/gc') {
      const [lng, lat] = (u.searchParams.get('coords') || '').split(',').map(Number);
      const hit = Object.values(PLACES).find((p) => Math.abs(p.lat - lat) < 1e-6 && Math.abs(p.lng - lng) < 1e-6);
      if (!hit) return json(200, { status: { code: 3, name: 'no results', message: '' }, results: [] });
      const region = { area0: { name: 'kr' }, area1: { name: '가상시' }, area2: { name: '가상구' }, area3: { name: '모의동' }, area4: { name: '' } };
      return json(200, { status: { code: 0, name: 'ok', message: 'done' }, results: [
        { name: 'roadaddr', region, land: { name: '테스트로', number1: '1', number2: '', addition0: { type: 'building', value: '시험빌딩' } } },
        { name: 'addr', region, land: { type: '1', number1: '10', number2: '3' } },
        { name: 'admcode', region },
      ] });
    }
    if (u.pathname === '/map-direction/v1/driving' || u.pathname === '/map-direction-15/v1/driving') {
      const [sl, sa] = (u.searchParams.get('start') || '').split(',').map(Number);
      const [gl, ga] = (u.searchParams.get('goal') || '').split(',').map(Number);
      if (sl === gl && sa === ga) return json(200, { code: 1, message: '출발지와 도착지가 동일합니다.' });
      const way = (u.searchParams.get('waypoints') || '').split('|').filter(Boolean).length;
      const options = (u.searchParams.get('option') || 'traoptimal').split(':');
      const section = [
        { pointIndex: 0, pointCount: 10, distance: 2000, name: '모의대로', congestion: 1, speed: 50 },
        { pointIndex: 10, pointCount: 10, distance: 1500, name: '가상로', congestion: 2, speed: 20 },
        { pointIndex: 20, pointCount: 10, distance: 900, name: '예시길', congestion: 3, speed: 8 },
      ];
      const dist = Math.round(Math.hypot(gl - sl, ga - sa) * 111000) + way * 1000;
      const duration = (sl === 127.06 ? 22 * 60000 + 24000 : 25 * 60000) + way * 5 * 60000; // 25분(경도 127.06에서 출발하면 22분 24초) + 경유지마다 5분
      return json(200, { code: 0, message: '길찾기를 성공하였습니다.', currentDateTime: '2026-12-18T09:00:00', route: Object.fromEntries(options.map((o) => {
        const free = o === 'traavoidtoll'; // 무료 우선은 12분 더 걸린다
        const toll = options.length > 1 && !free ? 1900 : 0;
        return [o, [{ summary: { start: { location: [sl, sa] }, goal: { location: [gl, ga] }, distance: dist + (free ? 3000 : 0), duration: duration + (free ? 12 * 60000 : 0), tollFare: toll, taxiFare: 15000, fuelPrice: 2500 }, path: [], section }]];
      })) });
    }
    json(404, {});
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, state, close: () => new Promise((r) => server.close(r)) })));
}
