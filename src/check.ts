// 연결 점검: 켜진 기능마다 실제로 한 번 연결해 보고, 안 되면 어디서 고치는지 알려 준다.
// 인증 정보 · 메일 내용 · 일정 제목은 결과에 넣지 않는다.

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Config } from './config.js';
import { MailService } from './mail/service.js';
import { NaverCalDAV } from './calendar/caldav.js';
import { MapService } from './map/service.js';
import { ToolError, ok, run } from './util.js';

export type Status = 'ok' | 'off' | 'warn' | 'fail';
export interface CheckItem { feature: string; status: Status; detail: string; fix?: string }

// 상태는 글자로 보여 준다 (이모지 쓰지 않음 · docs/WRITING.md)
export const STATUS_LABEL: Record<Status, string> = { ok: '정상', off: '꺼짐', warn: '확인 필요', fail: '오류' };

const FIX = {
  naverKey: '네이버 내정보 > 보안설정 > 2단계 인증 > 애플리케이션 비밀번호 관리에서 새 비밀번호를 만들어 넣어 주세요. 평소 로그인 비밀번호와 달라요.',
  imap: '네이버 메일 환경설정 > POP3/IMAP 설정 > IMAP/SMTP 설정에서 「사용함」을 고르고 저장해 주세요. 오래 쓰지 않으면 「사용 안 함」으로 바뀔 수 있어요.',
  maps: '네이버 클라우드 콘솔 Maps > Application에서 Client ID와 Client Secret을 확인하고, Geocoding · Reverse Geocoding · Directions 5 · Directions 15가 선택돼 있는지 봐 주세요.',
  hub: '네이버 클라우드 콘솔 NAVER API HUB > Application에서 Client ID와 Client Secret, 지역 검색 이용 신청을 확인해 주세요.',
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
  return out;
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
  const map = new MapService(cfg.maps, cfg.search);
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
  if (!cfg.search) {
    out.push({ feature: '장소 검색', status: 'off', detail: 'NAVER API HUB 인증 정보가 없어요', fix: FIX.hub });
  } else {
    try {
      const hits = await withTimeout(map.places('서울시청', 1));
      out.push(hits.length
        ? { feature: '장소 검색', status: 'ok', detail: '장소 검색 응답을 받았어요' }
        : { feature: '장소 검색', status: 'warn', detail: '응답은 받았지만 결과가 비어 있어요', fix: FIX.hub });
    } catch (err) {
      const e = why(err);
      out.push({ feature: '장소 검색', status: 'fail', detail: e.message, fix: FIX.hub });
    }
  }
  return out;
}

export async function runChecks(cfg: Config): Promise<CheckItem[]> {
  const [mail, cal, maps] = await Promise.all([checkMail(cfg), checkCalendar(cfg), checkMaps(cfg)]);
  const items = [...mail, ...cal, ...maps];
  const calOk = cal.some((x) => x.status === 'ok');
  const mapsOk = maps.some((x) => x.feature === '지도' && x.status === 'ok');
  if (!cfg.calendar || !cfg.maps) {
    items.push({ feature: '출발 시각', status: 'off', detail: '캘린더와 지도가 모두 켜져 있어야 해요' });
  } else if (!calOk || !mapsOk) {
    items.push({ feature: '출발 시각', status: 'warn', detail: '캘린더나 지도 연결에 오류가 있어 쓸 수 없어요' });
  } else if (!cfg.home) {
    items.push({ feature: '출발 시각', status: 'warn', detail: '출발지가 없어 물을 때마다 출발지를 알려 줘야 해요', fix: '설정의 「출발지」 칸에 주소를 넣어 주세요.' });
  } else {
    items.push({ feature: '출발 시각', status: 'ok', detail: '출발지가 설정돼 있어요' });
  }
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
  return [head, '', ...lines].join('\n');
}

export function registerCheckTool(server: McpServer, cfg: Config) {
  server.registerTool('naver_mcp_check', {
    title: '연결 점검하기',
    description: '기능마다 네이버에 실제로 연결해 보고, 켜진 기능과 꺼진 기능, 고칠 곳을 알려 줘요. 설치한 뒤나 무언가 안 될 때 써요.',
    inputSchema: { verbose: z.boolean().optional().describe('항목별 자료도 함께 받을지 (기본값 false)') },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (a) => run(async () => {
    const items = await runChecks(cfg);
    const res = ok({ items }, formatChecks(items));
    if (!a.verbose) res.content = [{ type: 'text', text: formatChecks(items) }];
    return res;
  }));
}
