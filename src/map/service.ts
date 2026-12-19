// 네이버 지도: 네이버 클라우드 Maps(주소 ↔ 좌표 · 자동차 길) + NAVER API HUB(장소 이름 검색)
// 응답은 저장하거나 캐시하지 않는다.

import type { Config } from '../config.js';
import { ToolError } from '../util.js';

// input: 사람이 준 원래 글(일정 장소 칸 등). 링크 이름에는 쓰지 않는다
export interface Point { lat: number; lng: number; name?: string; address?: string; input?: string }
export type PointInput = string | { lat: number; lng: number; name?: string };

type Fetch = typeof globalThis.fetch;

const stripTags = (s: string) => String(s || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();

// 장소 검색 좌표: WGS84. 정수(×10^7)로 오는 경우와 소수로 오는 경우를 모두 받는다.
export function hubCoord(v: string | number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return NaN;
  return Math.abs(n) > 1000 ? n / 1e7 : n;
}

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

export class MapService {
  constructor(
    private maps: Config['maps'],
    private search: Config['search'],
    private fetchImpl: Fetch = globalThis.fetch,
  ) {}

  get hasMaps() { return !!this.maps; }
  get hasSearch() { return !!this.search; }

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

  async places(query: string, display = 5, sort: 'random' | 'comment' = 'random') {
    if (!this.search) throw new ToolError('DISABLED', '장소 검색 인증 정보(NAVER_API_HUB_CLIENT_ID, NAVER_API_HUB_CLIENT_SECRET)가 없어요');
    const u = new URL('/search/v1/local', this.search.base);
    u.searchParams.set('query', query);
    u.searchParams.set('display', String(Math.min(5, Math.max(1, display))));
    u.searchParams.set('sort', sort);
    const j = await this.getJson(u.toString(), { 'X-NCP-APIGW-API-KEY-ID': this.search.clientId, 'X-NCP-APIGW-API-KEY': this.search.clientSecret, Accept: 'application/json' }, '장소 검색');
    return (j.items || []).map((it: { title: string; category?: string; address?: string; roadAddress?: string; mapx: string; mapy: string; link?: string }) => ({
      name: stripTags(it.title),
      category: it.category || '',
      address: it.roadAddress || it.address || '',
      lat: hubCoord(it.mapy),
      lng: hubCoord(it.mapx),
      ...(it.link ? { link: it.link } : {}),
    })).filter((p: Point) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  }

  // 문자열(주소 · 장소 이름 · "위도,경도") 또는 좌표 → 좌표. 못 찾으면 null (추측하지 않는다)
  async resolve(input: PointInput): Promise<Point | null> {
    if (typeof input !== 'string') return { lat: input.lat, lng: input.lng, ...(input.name ? { name: input.name } : {}) };
    const s = input.trim();
    if (!s) return null;
    const c = parseCoord(s);
    if (c) return c;
    if (this.maps) {
      for (const q of addressVariants(s)) {
        const hits = await this.geocode(q);
        // 링크 이름은 찾아낸 주소로 (일정 원문은 input에 남김 · 2026-12-19)
        if (hits.length) return { ...hits[0], ...(hits[0].address ? {} : { name: q }), input: s };
      }
    }
    if (this.search) {
      const hits = await this.places(s, 1);
      if (hits.length) return { lat: hits[0].lat, lng: hits[0].lng, name: hits[0].name, address: hits[0].address, input: s };
    }
    return null;
  }

  async driving(start: Point, goal: Point, waypoints: Point[] = [], option: DirectionsOption = 'trafast') {
    if (waypoints.length > 15) throw new ToolError('BAD_INPUT', '경유지는 15곳까지 넣을 수 있어요');
    const api = waypoints.length > 5 ? 'directions15' : 'directions5';
    const u = new URL(api === 'directions15' ? '/map-direction-15/v1/driving' : '/map-direction/v1/driving', this.maps!.base);
    u.searchParams.set('start', `${start.lng},${start.lat}`);
    u.searchParams.set('goal', `${goal.lng},${goal.lat}`);
    if (waypoints.length) u.searchParams.set('waypoints', waypoints.map((w) => `${w.lng},${w.lat}`).join('|'));
    u.searchParams.set('option', option);
    const j = await this.getJson(u.toString(), this.mapsHeaders(), '자동차 길찾기');
    if (j.code !== 0) {
      const why: Record<number, string> = { 1: '출발지와 도착지가 같아요', 2: '출발지나 도착지 근처에 자동차 길이 없어요', 3: '자동차로 갈 수 없는 경로예요', 4: '경유지 근처에 자동차 길이 없어요', 5: '경로가 너무 길어요 (1,500km 이상)' };
      throw new ToolError('NO_ROUTE', why[j.code] || '자동차 길을 찾지 못했어요');
    }
    const r = j.route?.[option]?.[0] || Object.values(j.route || {}).flat()[0];
    if (!r?.summary) throw new ToolError('NO_ROUTE', '자동차 길을 찾지 못했어요');
    const s = r.summary;
    return {
      api,
      option,
      distanceKm: Math.round(s.distance / 100) / 10,
      durationMin: Math.round(s.duration / 60000),
      durationMs: s.duration as number,
      tollFare: s.tollFare ?? null,
      taxiFare: s.taxiFare ?? null,
      fuelPrice: s.fuelPrice ?? null,
      queriedAt: j.currentDateTime || null,
    };
  }
}
