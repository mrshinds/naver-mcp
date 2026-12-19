// 네이버 지도 길찾기 링크
// 앱: 네이버 클라우드 공식 안내의 URL Scheme (nmap://route/car · public · walk)
// 웹: 공식 안내에 웹 대체 주소가 없어, 네이버 지도 웹(map.naver.com)의 길찾기 주소 형식을 쓴다.
//     웹 주소 형식은 네이버가 예고 없이 바꿀 수 있다.

import type { Point } from './service.js';

export const APP_NAME = 'io.github.mrshinds.naver-mcp';

type Mode = 'car' | 'public' | 'walk';
const WEB_MODE: Record<Mode, string> = { car: 'car', public: 'transit', walk: 'walk' };

// WGS84 → 웹 메르카토르(EPSG:3857). 네이버 지도 웹 주소가 이 좌표를 쓴다.
export function toMercator(p: Point) {
  const R = 6378137;
  const x = (p.lng * Math.PI / 180) * R;
  const y = Math.log(Math.tan(Math.PI / 4 + (p.lat * Math.PI / 180) / 2)) * R;
  return { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
}

const label = (p: Point, fallback: string) => (p.name || p.address || fallback).replace(/[,/]/g, ' ').trim();

export function appLink(mode: Mode, from: Point | null, to: Point, via: Point[] = []) {
  const q = new URLSearchParams();
  if (from) {
    q.set('slat', String(from.lat));
    q.set('slng', String(from.lng));
    q.set('sname', label(from, '출발'));
  }
  q.set('dlat', String(to.lat));
  q.set('dlng', String(to.lng));
  q.set('dname', label(to, '도착'));
  via.slice(0, APP_VIA_MAX).forEach((v, i) => {
    q.set(`v${i + 1}lat`, String(v.lat));
    q.set(`v${i + 1}lng`, String(v.lng));
    q.set(`v${i + 1}name`, label(v, `경유${i + 1}`));
  });
  q.set('appname', APP_NAME);
  return `nmap://route/${mode}?${q.toString()}`;
}

export function webLink(mode: Mode, from: Point | null, to: Point) {
  const seg = (p: Point, fallback: string) => {
    const m = toMercator(p);
    return `${m.x},${m.y},${encodeURIComponent(label(p, fallback))},,`;
  };
  const s = from ? seg(from, '출발') : '-';
  return `https://map.naver.com/p/directions/${s}/${seg(to, '도착')}/-/${WEB_MODE[mode]}`;
}

export const APP_VIA_MAX = 5;

export function routeLinks(from: Point | null, to: Point, via: Point[] = []) {
  const out: Record<string, { app: string; web: string; note?: string }> = {};
  for (const [key, mode] of [['car', 'car'], ['transit', 'public'], ['walk', 'walk']] as const) {
    out[key] = { app: appLink(mode, from, to, mode === 'car' ? via : []), web: webLink(mode, from, to) };
  }
  // 앱 링크는 경유지를 5곳까지만 받는다 (2026-12-18 실측)
  if (via.length > APP_VIA_MAX) {
    out.car.note = `앱 링크에는 경유지 ${via.length}곳 중 앞 ${APP_VIA_MAX}곳만 들어갔어요. 나머지 경유지는 지도 앱에서 직접 추가해 주세요.`;
  }
  return out;
}
