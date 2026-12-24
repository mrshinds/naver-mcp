// 네이버 지도: 네이버 클라우드 Maps(주소 ↔ 좌표 · 자동차 길)
// 장소 이름 검색(NAVER API HUB 검색 API)은 쓰지 않는다. 이용약관이 검색 결과를 AI에 입력하는 것을 금지한다 (2026-09-20 시행)
// 응답은 저장하거나 캐시하지 않는다.

import { placeKey, type Car, type Config, type Place } from '../config.js';
import { ToolError } from '../util.js';

// input: 사람이 준 원래 글(일정 장소 칸 등). 링크 이름에는 쓰지 않는다
// place: 자주 가는 곳으로 등록해 둔 이름으로 찾았을 때 그 이름
export interface Point { lat: number; lng: number; name?: string; address?: string; input?: string; place?: string }
export type PointInput = string | { lat: number; lng: number; name?: string };

type Fetch = typeof globalThis.fetch;

const COORD_RE = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/;

export function parseCoord(s: string): Point | null {
  const m = s.match(COORD_RE);
  if (!m) return null;
  let a = Number(m[1]);
  let b = Number(m[2]);
  if (Math.abs(a) > 90) [a, b] = [b, a]; // 경도,위도 순으로 준 경우
  if (Math.abs(a) > 90 || Math.abs(b) > 180) return null;
  return { lat: a, lng: b };
}

// 일정 장소 글을 주소 검색에 맞게 다듬은 후보들 (실측: 「03938, 서울특별시, 마포구 모래내로  17」처럼 우편번호 · 쉼표가 섞여 옴)
export function addressVariants(raw: string): string[] {
  const base = raw
    .replace(/^\s*\(?\d{5}\)?\s*,?\s*/, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[,，]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const out = [raw.trim(), base];
  // 끝의 층 · 호 · 동 호수 같은 세부를 떼어 가며 한 단계씩 줄인다 (최대 2번)
  let cur = base;
  for (let i = 0; i < 2; i++) {
    const next = cur.replace(/\s+\S*(?:\d+층|\d+호|\d+동|B\d+|지하\s*\d+층?)\s*$/i, '');
    // 지점 · 건물 이름은 앞에 번지가 있을 때만 뗀다 (「모의 카페 본점」 같은 이름은 그대로)
    const trimmed = (/\d/.test(next) ? next.replace(/\s+[^\s\d]+(?:점|관|빌딩|타워|센터)\s*$/, '') : next).trim();
    if (!trimmed || trimmed === cur) break;
    out.push(trimmed);
    cur = trimmed;
  }
  return [...new Set(out.filter(Boolean))];
}

export const DIRECTIONS_OPTIONS = ['trafast', 'tracomfort', 'traoptimal', 'traavoidtoll', 'traavoidcaronly'] as const;
export type DirectionsOption = typeof DIRECTIONS_OPTIONS[number];

export const OPTION_LABEL: Record<DirectionsOption, string> = {
  trafast: '빠른 길', tracomfort: '편한 길', traoptimal: '최적', traavoidtoll: '무료 우선', traavoidcaronly: '자동차 전용 도로 피하기',
};

const NO_CAR: Car = { fuel: null, mileage: null, light: false };
const FUEL_LABEL = { gasoline: '휘발유', highgradegasoline: '고급휘발유', diesel: '경유', lpg: 'LPG', electric: '전기' } as const;

export interface SlowRoad { name: string; distanceKm: number; state: '서행' | '혼잡' }
export interface Drive {
  api: string;
  option: DirectionsOption;
  distanceKm: number;
  durationMin: number;
  tollFare: number | null;
  taxiFare: number | null;
  fuelPrice: number | null;
  fuelBasis?: string;
  slowRoads: SlowRoad[];
  queriedAt: string | null;
}
export class MapService {
  constructor(
    private maps: Config['maps'],
    private places: () => Place[] = () => [],
    private car: Car = NO_CAR,
    private fetchImpl: Fetch = globalThis.fetch,
  ) {}

  get hasMaps() { return !!this.maps; }

  private async getJson(url: string, headers: Record<string, string>, what: string): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    let res: Response;
    try {
      res = await this.fetchImpl(url, { headers, signal: AbortSignal.timeout(15000) });
    } catch (err) {
      const e = err as { cause?: { code?: string }; name?: string };
      throw new ToolError('NAVER_NETWORK', `${what} 서버에 연결하지 못했어요 (${e?.cause?.code || e?.name || 'error'})`);
    }
    const text = await res.text();
    if (res.status === 401) throw new ToolError('NAVER_AUTH', `${what} 인증에 실패했어요 (401). Client ID와 Client Secret, 쓸 API를 선택했는지 확인해 주세요.`);
    if (res.status === 429) throw new ToolError('QUOTA', `${what} 호출 한도를 넘었어요 (429). 네이버 클라우드 콘솔에서 API 선택과 한도를 확인해 주세요.`);
    if (!res.ok) throw new ToolError('NAVER_HTTP', `${what} 요청에 실패했어요 (${res.status})`);
    try { return JSON.parse(text); } catch { throw new ToolError('NAVER_HTTP', `${what} 응답을 읽지 못했어요`); }
  }

  private mapsHeaders() {
    if (!this.maps) throw new ToolError('DISABLED', '지도 인증 정보(NAVER_MAPS_CLIENT_ID, NAVER_MAPS_CLIENT_SECRET)가 없어요');
    return { 'x-ncp-apigw-api-key-id': this.maps.keyId, 'x-ncp-apigw-api-key': this.maps.key, Accept: 'application/json' };
  }

  async geocode(query: string, near?: Point): Promise<Point[]> {
    const u = new URL('/map-geocode/v2/geocode', this.maps!.base);
    u.searchParams.set('query', query);
    if (near) u.searchParams.set('coordinate', `${near.lng},${near.lat}`);
    const j = await this.getJson(u.toString(), this.mapsHeaders(), '주소 검색');
    if (j.status && j.status !== 'OK') throw new ToolError('NAVER_HTTP', '주소 검색에 실패했어요');
    return (j.addresses || []).map((a: { roadAddress?: string; jibunAddress?: string; x: string; y: string }) => ({
      lat: Number(a.y),
      lng: Number(a.x),
      address: a.roadAddress || a.jibunAddress || '',
      ...(a.jibunAddress && a.roadAddress ? { jibunAddress: a.jibunAddress } : {}),
    }));
  }

  async reverse(p: Point) {
    const u = new URL('/map-reversegeocode/v2/gc', this.maps!.base);
    u.searchParams.set('coords', `${p.lng},${p.lat}`);
    u.searchParams.set('orders', 'roadaddr,addr,admcode');
    u.searchParams.set('output', 'json');
    const j = await this.getJson(u.toString(), this.mapsHeaders(), '위치로 주소 찾기');
    if (j.status?.code === 3) return { road: null, jibun: null, area: null };
    if (j.status && j.status.code !== 0) throw new ToolError('NAVER_HTTP', '위치로 주소 찾기에 실패했어요');
    const out: { road: string | null; jibun: string | null; area: string | null; building?: string } = { road: null, jibun: null, area: null };
    for (const r of j.results || []) {
      const g = r.region || {};
      const area = [g.area1?.name, g.area2?.name, g.area3?.name, g.area4?.name].filter(Boolean).join(' ');
      const land = r.land || {};
      if (r.name === 'roadaddr' && land.name) {
        out.road = [area.split(' ').slice(0, 2).join(' '), land.name, [land.number1, land.number2].filter(Boolean).join('-')].filter(Boolean).join(' ');
        if (land.addition0?.value) out.building = land.addition0.value;
      } else if (r.name === 'addr') {
        out.jibun = [area, (land.type === '2' ? '산 ' : '') + [land.number1, land.number2].filter(Boolean).join('-')].filter((x) => x && x.trim()).join(' ');
      } else if (r.name === 'admcode' && !out.area) {
        out.area = area;
      }
    }
    return out;
  }

  // 문자열(주소 · "위도,경도") 또는 좌표 → 좌표. 못 찾으면 null (추측하지 않는다)
  async resolve(input: PointInput): Promise<Point | null> {
    if (typeof input !== 'string') return { lat: input.lat, lng: input.lng, ...(input.name ? { name: input.name } : {}) };
    const s = input.trim();
    if (!s) return null;
    const c = parseCoord(s);
    if (c) return c;
    const saved = this.savedPlace(s);
    if (saved) {
      const p = parseCoord(saved.address) ?? await this.lookup(saved.address);
      if (!p) throw new ToolError('PLACE_NOT_FOUND', `자주 가는 곳 「${saved.name}」의 주소를 찾지 못했어요. 등록한 주소가 맞는지 확인해 주세요.`);
      return { ...p, input: s, place: saved.name };
    }
    return this.lookup(s);
  }

  savedPlace(name: string): Place | null {
    const k = placeKey(name);
    return this.places().find((p) => placeKey(p.name) === k) ?? null;
  }

  // 일정에 적힌 장소. 주소로 찾지 못하면 「회사 3층」, 「회사 (대회의실)」처럼 등록한 이름에 세부가 붙은 경우인지 본다
  async resolveEvent(location: string): Promise<Point | null> {
    const p = await this.resolve(location);
    if (p) return p;
    for (const part of [location.split(/[,，(（\n]/)[0], ...addressVariants(location)]) {
      const saved = this.savedPlace(part);
      if (saved) return { ...(await this.resolve(saved.name))!, input: location };
    }
    return null;
  }

  // 등록하기 전에 주소를 확인한다. 같은 주소는 하나로 합친다
  async candidates(address: string): Promise<(Point & { jibunAddress?: string })[]> {
    for (const q of addressVariants(address)) {
      const hits = await this.geocode(q);
      if (hits.length) return [...new Map(hits.map((h) => [h.address, h])).values()];
    }
    return [];
  }

  private async lookup(s: string): Promise<Point | null> {
    if (this.maps) {
      for (const q of addressVariants(s)) {
        const hits = await this.geocode(q);
        // 링크 이름은 찾아낸 주소로 (일정 원문은 input에 남김 · 2026-12-19)
        if (hits.length) return { ...hits[0], ...(hits[0].address ? {} : { name: q }), input: s };
      }
    }
    return null;
  }

  async driving(start: Point, goal: Point, waypoints: Point[] = [], option: DirectionsOption = 'trafast'): Promise<Drive> {
    return (await this.drives(start, goal, waypoints, [option]))[0];
  }

  // 한 번 조회로 길 종류를 셋까지 받는다
  async drives(start: Point, goal: Point, waypoints: Point[], options: DirectionsOption[]): Promise<Drive[]> {
    if (waypoints.length > 15) throw new ToolError('BAD_INPUT', '경유지는 15곳까지 넣을 수 있어요');
    const api = waypoints.length > 5 ? 'directions15' : 'directions5';
    const u = new URL(api === 'directions15' ? '/map-direction-15/v1/driving' : '/map-direction/v1/driving', this.maps!.base);
    u.searchParams.set('start', `${start.lng},${start.lat}`);
    u.searchParams.set('goal', `${goal.lng},${goal.lat}`);
    if (waypoints.length) u.searchParams.set('waypoints', waypoints.map((w) => `${w.lng},${w.lat}`).join('|'));
    u.searchParams.set('option', options.join(':'));
    const { fuel, mileage, light } = this.car;
    if (light) u.searchParams.set('cartype', '6');
    if (fuel && fuel !== 'electric') u.searchParams.set('fueltype', fuel);
    if (mileage && fuel !== 'electric') u.searchParams.set('mileage', String(mileage));
    const j = await this.getJson(u.toString(), this.mapsHeaders(), '자동차 길찾기');
    if (j.code !== 0) {
      const why: Record<number, string> = { 1: '출발지와 도착지가 같아요', 2: '출발지나 도착지 근처에 자동차 길이 없어요', 3: '자동차로 갈 수 없는 경로예요', 4: '경유지 근처에 자동차 길이 없어요', 5: '경로가 너무 길어요 (1,500km 이상)' };
      throw new ToolError('NO_ROUTE', why[j.code] || '자동차 길을 찾지 못했어요');
    }
    const out: Drive[] = [];
    for (const option of options) {
      const r = j.route?.[option]?.[0] ?? (options.length === 1 ? Object.values(j.route || {}).flat()[0] : null);
      if (!r?.summary) continue;
      const s = r.summary;
      out.push({
        api,
        option,
        distanceKm: Math.round(s.distance / 100) / 10,
        // 올림: 보여 주는 분과 출발 시각 계산이 어긋나지 않고, 늦는 쪽으로 줄지 않게
        durationMin: Math.ceil(s.duration / 60000),
        tollFare: s.tollFare ?? null,
        taxiFare: s.taxiFare ?? null,
        ...(fuel === 'electric'
          ? { fuelPrice: null }
          : { fuelPrice: s.fuelPrice ?? null, fuelBasis: `${FUEL_LABEL[fuel ?? 'gasoline']} · ${mileage ?? 14}km/L${fuel || mileage ? '' : ' (기본값)'}` }),
        slowRoads: slowRoads(r.section),
        queriedAt: j.currentDateTime || null,
      });
    }
    if (!out.length) throw new ToolError('NO_ROUTE', '자동차 길을 찾지 못했어요');
    return out;
  }
}

// 막히는 도로만, 같은 이름은 합쳐서 긴 순서로 다섯 곳
function slowRoads(sections: unknown): SlowRoad[] {
  const sum = new Map<string, SlowRoad>();
  for (const x of (Array.isArray(sections) ? sections : []) as { name?: string; distance?: number; congestion?: number }[]) {
    const c = Number(x.congestion ?? 0);
    if ((c !== 2 && c !== 3) || !x.name) continue;
    const state = c === 3 ? '혼잡' : '서행';
    const k = `${x.name}/${state}`;
    const cur = sum.get(k) ?? { name: x.name, distanceKm: 0, state };
    cur.distanceKm += (x.distance ?? 0) / 1000;
    sum.set(k, cur);
  }
  return [...sum.values()].sort((a, b) => b.distanceKm - a.distanceKm).slice(0, 5).map((r) => ({ ...r, distanceKm: Math.round(r.distanceKm * 10) / 10 }));
}
