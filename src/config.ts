// 설정은 환경 변수로만 받는다. 인증 정보가 있는 기능만 켜진다.

import { canPickFiles } from './mail/pick.js';
import { canOpenBrowser } from './map/open.js';

export interface Config {
  timeZone: string;
  mail: null | {
    user: string;
    password: string;
    imap: { host: string; port: number; secure: boolean };
    smtp: { host: string; port: number; secure: boolean };
    allowSend: boolean;
    draftsFolder: string | null;
    downloadDir: string | null;
    attachDir: string | null;
    filePicker: boolean;
    allowOrganize: boolean;
  };
  calendar: null | {
    user: string;
    password: string;
    url: string;
    allowDelete: boolean;
  };
  maps: null | { keyId: string; key: string; base: string };
  home: string | null;
  places: Place[];
  placeErrors: number;
  car: Car;
  carErrors: number;
  openBrowser: boolean;
}

// 내 차: 유류비와 통행료 계산에만 쓴다. 비워 두면 네이버 기본값(휘발유 · 14km/L · 소형차)
export interface Car { fuel: Fuel | null; mileage: number | null; light: boolean }
export type Fuel = 'gasoline' | 'highgradegasoline' | 'diesel' | 'lpg' | 'electric';

// 자주 가는 곳: 사용자가 이름을 붙여 둔 주소
export interface Place { name: string; address: string }

const on = (v: string | undefined) => /^(1|true|yes|on)$/i.test(String(v ?? '').trim());
const off = (v: string | undefined) => /^(0|false|no|off)$/i.test(String(v ?? '').trim());
// 설치형(.mcpb)에서 비워 둔 칸은 「${user_config.…}」 글자 그대로 넘어올 수 있어 빈 값으로 본다
const UNFILLED = /^\$\{[^}]+\}$/;
const val = (v: string | undefined) => {
  const s = String(v ?? '').trim();
  return s && !UNFILLED.test(s) ? s : null;
};
const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
};

// 이름은 띄어쓰기와 대소문자만 무시하고 전체가 같을 때만 같은 곳으로 본다
export const placeKey = (s: string) => s.normalize('NFC').replace(/\s+/g, '').toLowerCase();

// 「회사=도로명 주소; 학원=도로명 주소」 (줄바꿈으로 나눠도 된다)
export function parsePlaces(raw: string | null): { places: Place[]; errors: number } {
  const places: Place[] = [];
  let errors = 0;
  for (const part of (raw ?? '').split(/[;\n]/)) {
    if (!part.trim()) continue;
    const i = part.indexOf('=');
    const name = part.slice(0, Math.max(i, 0)).trim();
    const address = i < 0 ? '' : part.slice(i + 1).trim();
    if (!name || !address || places.some((p) => placeKey(p.name) === placeKey(name))) { errors++; continue; }
    places.push({ name, address });
  }
  return { places, errors };
}

const FUELS: Record<string, Fuel> = {
  휘발유: 'gasoline', 가솔린: 'gasoline', gasoline: 'gasoline',
  고급휘발유: 'highgradegasoline', highgradegasoline: 'highgradegasoline',
  경유: 'diesel', 디젤: 'diesel', diesel: 'diesel',
  lpg: 'lpg', 엘피지: 'lpg',
  전기: 'electric', 전기차: 'electric', electric: 'electric',
};

export function parseCar(fuelRaw: string | null, mileageRaw: string | null, light: boolean): { car: Car; errors: number } {
  let errors = 0;
  const fuel = fuelRaw ? FUELS[placeKey(fuelRaw)] ?? null : null;
  if (fuelRaw && !fuel) errors++;
  const m = mileageRaw ? Number(mileageRaw.replace(/\s*km\s*\/\s*l\s*$/i, '')) : NaN;
  const mileage = Number.isFinite(m) && m >= 1 && m <= 100 ? m : null;
  if (mileageRaw && mileage === null) errors++;
  return { car: { fuel, mileage, light }, errors };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const user = val(env.NAVER_ID);
  const password = val(env.NAVER_APP_PASSWORD);
  const naver = user && password ? { user, password } : null;

  const mapsId = val(env.NAVER_MAPS_CLIENT_ID);
  const mapsKey = val(env.NAVER_MAPS_CLIENT_SECRET);
  const { places, errors: placeErrors } = parsePlaces(val(env.NAVER_MCP_PLACES));
  const { car, errors: carErrors } = parseCar(val(env.NAVER_MCP_CAR_FUEL), val(env.NAVER_MCP_CAR_MILEAGE), on(env.NAVER_MCP_CAR_LIGHT));

  return {
    timeZone: val(env.NAVER_MCP_TIMEZONE) ?? 'Asia/Seoul',
    mail: naver && !off(env.NAVER_MCP_MAIL)
      ? {
          ...naver,
          imap: {
            host: val(env.NAVER_MCP_IMAP_HOST) ?? 'imap.naver.com',
            port: num(env.NAVER_MCP_IMAP_PORT, 993),
            secure: !off(env.NAVER_MCP_IMAP_SECURE),
          },
          smtp: {
            host: val(env.NAVER_MCP_SMTP_HOST) ?? 'smtp.naver.com',
            port: num(env.NAVER_MCP_SMTP_PORT, 465),
            secure: !off(env.NAVER_MCP_SMTP_SECURE),
          },
          allowSend: on(env.NAVER_MCP_ALLOW_SEND),
          draftsFolder: val(env.NAVER_MCP_DRAFTS_FOLDER),
          downloadDir: val(env.NAVER_MCP_DOWNLOAD_DIR),
          attachDir: val(env.NAVER_MCP_ATTACH_DIR),
          // 화면이 없는 컴퓨터에서는 끌 수 있다
          filePicker: canPickFiles() && !off(env.NAVER_MCP_FILE_PICKER),
          allowOrganize: on(env.NAVER_MCP_ALLOW_ORGANIZE),
        }
      : null,
    calendar: naver && !off(env.NAVER_MCP_CALENDAR)
      ? {
          ...naver,
          url: val(env.NAVER_MCP_CALDAV_URL) ?? 'https://caldav.calendar.naver.com',
          allowDelete: on(env.NAVER_MCP_ALLOW_DELETE),
        }
      : null,
    maps: mapsId && mapsKey
      ? { keyId: mapsId, key: mapsKey, base: val(env.NAVER_MCP_MAPS_BASE) ?? 'https://maps.apigw.ntruss.com' }
      : null,
    home: val(env.NAVER_MCP_HOME),
    places,
    placeErrors,
    car,
    carErrors,
    openBrowser: canOpenBrowser() && !off(env.NAVER_MCP_OPEN_BROWSER),
  };
}
