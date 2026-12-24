// 연결 점검: 켜진 기능마다 실제로 한 번 연결해 보고, 안 되면 어디서 고치는지 알려 준다.
// 인증 정보 · 메일 내용 · 일정 제목은 결과에 넣지 않는다.

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { stat } from 'node:fs/promises';
import type { Config } from './config.js';
import { MailService } from './mail/service.js';
import { NaverCalDAV } from './calendar/caldav.js';
import { MapService } from './map/service.js';
import { PlaceBook, type SavedPlace } from './map/places.js';
import { workHoursText } from './config.js';
import { VERSION } from './version.js';
import { ToolError, ok, run } from './util.js';

export type Status = 'ok' | 'off' | 'warn' | 'fail';
export interface CheckItem { feature: string; status: Status; detail: string; fix?: string }

// 상태는 글자로 보여 준다 (이모지 쓰지 않음 · docs/WRITING.md)
export const STATUS_LABEL: Record<Status, string> = { ok: '정상', off: '꺼짐', warn: '확인 필요', fail: '오류' };

const FIX = {
  naverKey: '네이버 내정보 > 보안설정 > 2단계 인증 > 애플리케이션 비밀번호 관리에서 새 비밀번호를 만들어 넣어 주세요. 평소 로그인 비밀번호와 달라요.',
  imap: '네이버 메일 환경설정 > POP3/IMAP 설정 > IMAP/SMTP 설정에서 「사용함」을 고르고 저장해 주세요. 오래 쓰지 않으면 「사용 안 함」으로 바뀔 수 있어요.',
  maps: '네이버 클라우드 콘솔 Maps > Application에서 Client ID와 Client Secret을 확인하고, Geocoding · Reverse Geocoding · Directions 5 · Directions 15가 선택돼 있는지 봐 주세요.',
};

const withTimeout = <T>(p: Promise<T>, ms = 25000) => Promise.race([
  p,
  new Promise<T>((_, rej) => setTimeout(() => rej(new ToolError('TIMEOUT', '25초 동안 응답이 없었어요.')), ms)),
]);

const why = (err: unknown) => (err instanceof ToolError ? err : new ToolError('ERROR', '알 수 없는 오류가 생겼어요.'));

async function checkMail(cfg: Config): Promise<CheckItem[]> {
  if (!cfg.mail) {
    return [{ feature: '메일', status: 'off', detail: '네이버 아이디와 애플리케이션 비밀번호가 없어요', fix: FIX.naverKey }];
  }
  const svc = new MailService(cfg.mail);
  const out: CheckItem[] = [];
  try {
    const folders = await withTimeout(svc.folders(false));
    out.push({ feature: '메일', status: 'ok', detail: `편지함 ${folders.length}개를 읽을 수 있어요` });
  } catch (err) {
    const e = why(err);
    out.push({ feature: '메일', status: 'fail', detail: e.message, fix: e.code === 'NAVER_AUTH' ? `${FIX.imap} ${FIX.naverKey}` : '인터넷 연결과 방화벽을 확인해 주세요.' });
  }
  if (!cfg.mail.allowSend) {
    out.push({ feature: '메일 보내기', status: 'off', detail: '보낼 메일은 임시보관함에 임시저장해요', fix: '바로 보내려면 설정에서 「메일 바로 보내기 허용」을 켜 주세요.' });
  } else {
    try {
      await withTimeout(svc.verifySmtp());
      out.push({ feature: '메일 보내기', status: 'ok', detail: '보낼 때마다 확인을 받아요' });
    } catch (err) {
      const e = why(err);
      out.push({ feature: '메일 보내기', status: 'fail', detail: e.message, fix: e.code === 'NAVER_AUTH' ? FIX.imap : '인터넷 연결을 확인해 주세요.' });
    }
  }
  const dir = cfg.mail.attachDir;
  const pick = cfg.mail.filePicker;
  if (!dir) {
    out.push(pick
      ? { feature: '파일 첨부', status: 'ok', detail: '파일 선택 창에서 고른 파일을 붙일 수 있어요' }
      : { feature: '파일 첨부', status: 'off', detail: '「첨부할 파일 폴더」를 정하면 메일에 파일을 붙일 수 있어요' });
  } else {
    const there = await stat(dir).then((s) => s.isDirectory(), () => false);
    out.push(there
      ? { feature: '파일 첨부', status: 'ok', detail: pick ? '파일 선택 창에서 고른 파일이나 정해 둔 폴더의 파일을 붙일 수 있어요' : '정해 둔 폴더의 파일을 붙일 수 있어요' }
      : { feature: '파일 첨부', status: 'warn', detail: '「첨부할 파일 폴더」를 찾지 못했어요', fix: '설정에서 폴더를 다시 골라 주세요.' });
  }
  out.push(cfg.mail.allowOrganize
    ? { feature: '메일 정리', status: 'ok', detail: '메일을 옮기고 편지함을 만들거나 바꿀 수 있어요' }
    : { feature: '메일 정리', status: 'off', detail: '「메일 정리 허용」을 켜면 메일을 옮기고 편지함을 만들 수 있어요' });
  return out;
}

// 등록한 주소를 찾을 수 있는지만 본다. 주소는 결과에 넣지 않는다
async function checkPlaces(cfg: Config): Promise<CheckItem[]> {
  const feature = '자주 가는 곳';
  const fix = '대화에서 주소를 다시 알려 주거나, 설정에 적은 곳이면 「회사=도로명 주소; 학원=도로명 주소」 꼴로 고쳐 주세요.';
  const book = new PlaceBook(cfg.placesFile, cfg.places);
  let list: SavedPlace[];
  try {
    list = book.all();
  } catch (err) {
    return [{ feature, status: 'warn', detail: why(err).message }];
  }
  if (!list.length && !cfg.placeErrors) return [{ feature, status: 'off', detail: '「회사는 세종대로 110으로 등록해 줘」처럼 말하면 등록해요' }];
  if (!cfg.maps) return [{ feature, status: 'warn', detail: '지도 인증 정보가 있어야 쓸 수 있어요' }];
  const map = new MapService(cfg.maps, () => list);
  const bad: string[] = [];
  for (const p of list) {
    try {
      await withTimeout(map.resolve(p.name));
    } catch (err) {
      const e = why(err);
      if (e.code !== 'PLACE_NOT_FOUND') return [{ feature, status: 'warn', detail: '지도 연결에 오류가 있어 확인하지 못했어요' }];
      bad.push(p.name);
    }
  }
  const good = list.length - bad.length;
  if (!bad.length && !cfg.placeErrors) return [{ feature, status: 'ok', detail: `${good}곳의 주소를 찾았어요` }];
  const parts = [bad.length ? `주소를 찾지 못한 곳: ${bad.join(', ')}` : '', cfg.placeErrors ? `읽지 못한 항목 ${cfg.placeErrors}개` : ''].filter(Boolean);
  return [{ feature, status: 'warn', detail: parts.join(' · '), fix }];
}

function checkWork(cfg: Config): CheckItem[] {
  const feature = '근무 시간';
  if (cfg.workError) return [{ feature, status: 'warn', detail: '근무 시간을 읽지 못했어요', fix: '설정의 「근무 시간」에 「평일 09:00-18:00」이나 「월수금 10:00-17:00」 꼴로 적어 주세요.' }];
  if (!cfg.work) return [{ feature, status: 'off', detail: '적어 두면 근무 시간 일정은 회사에서 출발하는 것으로 계산해요' }];
  const has = new MapService(cfg.maps, () => new PlaceBook(cfg.placesFile, cfg.places).usable()).savedPlace('회사');
  return has
    ? [{ feature, status: 'ok', detail: `${workHoursText(cfg.work)} 일정은 회사에서 출발해요` }]
    : [{ feature, status: 'warn', detail: '「회사」가 등록돼 있지 않아 쓸 수 없어요', fix: '대화에서 「회사는 세종대로 110으로 등록해 줘」처럼 말해 주세요.' }];
}

function checkCar(cfg: Config): CheckItem[] {
  const feature = '내 차';
  if (cfg.carErrors) return [{ feature, status: 'warn', detail: '연료나 연비를 읽지 못했어요', fix: '연료는 휘발유, 고급휘발유, 경유, LPG, 전기 중 하나로, 연비는 12.5처럼 숫자로 적어 주세요.' }];
  const { fuel, mileage, light } = cfg.car;
  if (!fuel && !mileage && !light) return [{ feature, status: 'off', detail: '연료와 연비를 적으면 유류비를 내 차 기준으로 계산해요' }];
  return [{ feature, status: 'ok', detail: fuel === 'electric' ? '전기차라 유류비는 계산하지 않아요' : '유류비를 내 차 기준으로 계산해요' }];
}

async function checkCalendar(cfg: Config): Promise<CheckItem[]> {
  if (!cfg.calendar) {
    return [{ feature: '캘린더', status: 'off', detail: '네이버 아이디와 애플리케이션 비밀번호가 없어요', fix: FIX.naverKey }];
  }
  try {
    const dav = new NaverCalDAV({ user: cfg.calendar.user, password: cfg.calendar.password, base: cfg.calendar.url });
    const cals = await withTimeout(dav.listCalendars());
    const ro = cals.filter((c) => c.writable === false).length;
    const items: CheckItem[] = [{ feature: '캘린더', status: 'ok', detail: `캘린더 ${cals.length}개${ro ? ` (읽기 전용 ${ro}개)` : ''}${cfg.calendar.allowDelete ? ' · 일정 삭제 허용' : ''}` }];
    return items;
  } catch (err) {
    const e = why(err);
    return [{ feature: '캘린더', status: 'fail', detail: e.message, fix: e.code === 'NAVER_AUTH' ? FIX.naverKey : '인터넷 연결을 확인해 주세요.' }];
  }
}

async function checkMaps(cfg: Config): Promise<CheckItem[]> {
  const out: CheckItem[] = [];
  const map = new MapService(cfg.maps);
  if (!cfg.maps) {
    out.push({ feature: '지도', status: 'off', detail: '네이버 클라우드 Maps 인증 정보가 없어요', fix: FIX.maps });
  } else {
    try {
      const hits = await withTimeout(map.geocode('서울특별시 중구 세종대로 110'));
      out.push(hits.length
        ? { feature: '지도', status: 'ok', detail: '주소 검색 응답을 받았어요' }
        : { feature: '지도', status: 'warn', detail: '응답은 받았지만 결과가 비어 있어요', fix: FIX.maps });
    } catch (err) {
      const e = why(err);
      out.push({ feature: '지도', status: 'fail', detail: e.message, fix: FIX.maps });
    }
  }
  return out;
}

export async function runChecks(cfg: Config): Promise<CheckItem[]> {
  const [mail, cal, maps, places] = await Promise.all([checkMail(cfg), checkCalendar(cfg), checkMaps(cfg), checkPlaces(cfg)]);
  const items = [...mail, ...cal, ...maps];
  const calOk = cal.some((x) => x.status === 'ok');
  const mapsOk = maps.some((x) => x.feature === '지도' && x.status === 'ok');
  if (!cfg.calendar || !cfg.maps) {
    items.push({ feature: '출발 시각', status: 'off', detail: '캘린더와 지도가 모두 켜져 있어야 해요' });
  } else if (!calOk || !mapsOk) {
    items.push({ feature: '출발 시각', status: 'warn', detail: '캘린더나 지도 연결에 오류가 있어 쓸 수 없어요' });
  } else if (!cfg.home && !new PlaceBook(cfg.placesFile, cfg.places).usable().some((p) => p.name.trim() === '집')) {
    items.push({ feature: '출발 시각', status: 'warn', detail: '출발지가 없어 물을 때마다 출발지를 알려 줘야 해요', fix: '대화에서 「집은 세종대로 110으로 등록해 줘」처럼 말하거나, 설정의 「출발지 주소」를 채워 주세요.' });
  } else {
    items.push({ feature: '출발 시각', status: 'ok', detail: '출발지가 설정돼 있어요' });
  }
  items.push(...places, ...checkWork(cfg), ...checkCar(cfg));
  return items;
}

// 한글은 고정폭 글꼴에서 두 칸을 차지하므로 너비를 따로 센다
const width = (t: string) => [...t].reduce((n, ch) => n + (/[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]/.test(ch) ? 2 : 1), 0);
const pad = (t: string, w: number) => t + ' '.repeat(Math.max(0, w - width(t)));

export function formatChecks(items: CheckItem[]): string {
  const fw = Math.max(...items.map((x) => width(x.feature))) + 2;
  const sw = Math.max(...items.map((x) => width(STATUS_LABEL[x.status]))) + 2;
  const lines: string[] = [];
  for (const x of items) {
    lines.push(`${pad(x.feature, fw)}${pad(STATUS_LABEL[x.status], sw)}${x.detail}`);
    if (x.fix && x.status !== 'ok') lines.push(`${' '.repeat(fw + sw)}${x.fix}`);
  }
  const bad = items.filter((x) => x.status === 'fail').length;
  const warn = items.filter((x) => x.status === 'warn').length;
  const anyOn = items.some((x) => x.status !== 'off');
  const head = bad
    ? `연결 점검 결과: 오류 ${bad}개를 고쳐야 해요.`
    : !anyOn
      ? '연결 점검 결과: 켜진 기능이 없어요. 쓰려는 기능의 인증 정보를 넣어 주세요.'
      : warn
        ? `연결 점검 결과: 쓸 수 있어요. 확인할 곳이 ${warn}개 있어요.`
        : items.some((x) => x.status === 'off')
          ? '연결 점검 결과: 켜진 기능은 모두 정상이에요.'
          : '연결 점검 결과: 모두 정상이에요.';
  return [head, '', ...lines, '', `naver-mcp ${VERSION}`].join('\n');
}

export function registerCheckTool(server: McpServer, cfg: Config) {
  server.registerTool('naver_mcp_check', {
    title: '연결 점검하기',
    description: '기능마다 네이버에 실제로 연결해 보고, 켜진 기능과 꺼진 기능, 고칠 곳을 알려 줘요. 설치한 뒤나 무언가 안 될 때 써요.',
    inputSchema: { verbose: z.boolean().optional().describe('항목별 자료도 함께 받을지 (기본값 false)') },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (a) => run(async () => {
    const items = await runChecks(cfg);
    const res = ok({ version: VERSION, items }, formatChecks(items));
    if (!a.verbose) res.content = [{ type: 'text', text: formatChecks(items) }];
    return res;
  }));
}
