// 연결 점검: 켜진 기능마다 실제로 한 번 붙어 보고, 안 되면 어디서 고치는지 알려 준다.
// 열쇠 값 · 메일 내용 · 일정 제목은 결과에 넣지 않는다.

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Config } from './config.js';
import { MailService } from './mail/service.js';
import { NaverCalDAV } from './calendar/caldav.js';
import { MapService } from './map/service.js';
import { ToolError, ok, run } from './util.js';

export type Status = 'ok' | 'off' | 'warn' | 'fail';
export interface CheckItem { feature: string; status: Status; detail: string; fix?: string }

const MARK: Record<Status, string> = { ok: '✅', off: '⏸', warn: '⚠️', fail: '❌' };

const FIX = {
  naverKey: '네이버 → 내정보 → 보안설정 → 2단계 인증 → 애플리케이션 비밀번호 관리에서 새 비밀번호를 만들어 넣어 줘 (평소 로그인 비밀번호가 아니야)',
  imap: '네이버 메일 → 환경설정 → POP3/IMAP 설정 → IMAP/SMTP 설정 탭에서 「사용함」을 고르고 저장해 줘 (오래 안 쓰면 「사용 안 함」으로 바뀔 수 있어)',
  maps: '네이버 클라우드 콘솔 → Maps → Application에서 Client ID · Secret을 확인하고, 쓸 API(Geocoding · Reverse Geocoding · Directions 5 · Directions 15)가 선택돼 있는지 봐 줘',
  hub: '네이버 클라우드 콘솔 → NAVER API HUB → Application에서 Client ID · Secret과 지역 검색 이용 신청을 확인해 줘',
};

const withTimeout = <T>(p: Promise<T>, ms = 25000) => Promise.race([
  p,
  new Promise<T>((_, rej) => setTimeout(() => rej(new ToolError('TIMEOUT', '응답이 없어 (25초)')), ms)),
]);

const why = (err: unknown) => (err instanceof ToolError ? err : new ToolError('ERROR', '알 수 없는 오류'));

async function checkMail(cfg: Config): Promise<CheckItem[]> {
  if (!cfg.mail) {
    return [{ feature: '메일', status: 'off', detail: '꺼짐 · 네이버 아이디 · 애플리케이션 비밀번호가 없어', fix: FIX.naverKey }];
  }
  const svc = new MailService(cfg.mail);
  const out: CheckItem[] = [];
  try {
    const folders = await withTimeout(svc.folders(false));
    out.push({ feature: '메일', status: 'ok', detail: `읽기 · 초안 준비됨 (편지함 ${folders.length}개)` });
  } catch (err) {
    const e = why(err);
    out.push({ feature: '메일', status: 'fail', detail: e.message, fix: e.code === 'NAVER_AUTH' ? `${FIX.imap} · ${FIX.naverKey}` : '네트워크와 방화벽을 확인해 줘' });
  }
  if (!cfg.mail.allowSend) {
    out.push({ feature: '메일 보내기', status: 'off', detail: '꺼짐(기본값) · 보낼 메일은 임시보관함에 초안으로 넣어', fix: '바로 보내야 하면 설정에서 「메일 보내기 허용」을 켜 줘' });
  } else {
    try {
      await withTimeout(svc.verifySmtp());
      out.push({ feature: '메일 보내기', status: 'ok', detail: '켜짐 · 보내기 서버 로그인 확인 (보낼 때마다 확인을 받아)' });
    } catch (err) {
      const e = why(err);
      out.push({ feature: '메일 보내기', status: 'fail', detail: e.message, fix: e.code === 'NAVER_AUTH' ? FIX.imap : '네트워크를 확인해 줘' });
    }
  }
  return out;
}

async function checkCalendar(cfg: Config): Promise<CheckItem[]> {
  if (!cfg.calendar) {
    return [{ feature: '달력', status: 'off', detail: '꺼짐 · 네이버 아이디 · 애플리케이션 비밀번호가 없어', fix: FIX.naverKey }];
  }
  try {
    const dav = new NaverCalDAV({ user: cfg.calendar.user, password: cfg.calendar.password, base: cfg.calendar.url });
    const cals = await withTimeout(dav.listCalendars());
    const ro = cals.filter((c) => c.writable === false).length;
    const items: CheckItem[] = [{ feature: '달력', status: 'ok', detail: `캘린더 ${cals.length}개${ro ? ` (읽기 전용 ${ro}개)` : ''}${cfg.calendar.allowDelete ? ' · 지우기 켜짐' : ''}` }];
    return items;
  } catch (err) {
    const e = why(err);
    return [{ feature: '달력', status: 'fail', detail: e.message, fix: e.code === 'NAVER_AUTH' ? FIX.naverKey : '네트워크를 확인해 줘' }];
  }
}

async function checkMaps(cfg: Config): Promise<CheckItem[]> {
  const out: CheckItem[] = [];
  const map = new MapService(cfg.maps, cfg.search);
  if (!cfg.maps) {
    out.push({ feature: '지도', status: 'off', detail: '꺼짐 · 네이버 클라우드 Maps 열쇠가 없어 (주소 ↔ 좌표 · 자동차 길)', fix: FIX.maps });
  } else {
    try {
      const hits = await withTimeout(map.geocode('서울특별시 중구 세종대로 110'));
      out.push(hits.length
        ? { feature: '지도', status: 'ok', detail: '주소 검색 응답 확인' }
        : { feature: '지도', status: 'warn', detail: '응답은 왔지만 결과가 비었어', fix: FIX.maps });
    } catch (err) {
      const e = why(err);
      out.push({ feature: '지도', status: 'fail', detail: e.message, fix: FIX.maps });
    }
  }
  if (!cfg.search) {
    out.push({ feature: '장소 검색', status: 'off', detail: '꺼짐 · NAVER API HUB 열쇠가 없어 (가게 · 건물 이름으로 찾기)', fix: FIX.hub });
  } else {
    try {
      const hits = await withTimeout(map.places('서울시청', 1));
      out.push(hits.length
        ? { feature: '장소 검색', status: 'ok', detail: '장소 검색 응답 확인' }
        : { feature: '장소 검색', status: 'warn', detail: '응답은 왔지만 결과가 비었어', fix: FIX.hub });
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
    items.push({ feature: '출발 시각 알려 주기', status: 'off', detail: '꺼짐 · 달력과 지도가 모두 켜져야 해' });
  } else if (!calOk || !mapsOk) {
    items.push({ feature: '출발 시각 알려 주기', status: 'warn', detail: '달력이나 지도 점검이 실패해서 쓸 수 없어' });
  } else if (!cfg.home) {
    items.push({ feature: '출발 시각 알려 주기', status: 'warn', detail: '켜짐 · 출발지를 정해 두지 않아 물어볼 때마다 출발지를 말해야 해', fix: '설정의 「출발지(집)」 칸에 주소를 넣어 줘' });
  } else {
    items.push({ feature: '출발 시각 알려 주기', status: 'ok', detail: '켜짐 · 출발지 설정됨' });
  }
  return items;
}

export function formatChecks(items: CheckItem[]): string {
  const lines = items.map((x) => `${MARK[x.status]} ${x.feature} — ${x.detail}${x.fix && x.status !== 'ok' ? `\n   → ${x.fix}` : ''}`);
  const bad = items.filter((x) => x.status === 'fail').length;
  const anyOn = items.some((x) => x.status !== 'off');
  const head = bad ? `연결 점검: 고칠 것 ${bad}개` : anyOn ? '연결 점검: 막힌 곳 없음' : '연결 점검: 켜진 기능이 없어 — 쓰려는 기능의 열쇠를 넣어 줘';
  return [head, '', ...lines].join('\n');
}

export function registerCheckTool(server: McpServer, cfg: Config) {
  server.registerTool('naver_mcp_check', {
    title: '연결 점검',
    description: 'naver-mcp 설정이 제대로 됐는지 기능마다 실제로 붙어 보고, 켜진 기능 · 꺼진 기능 · 고칠 곳을 알려 준다. 설치한 뒤나 무언가 안 될 때 쓴다.',
    inputSchema: { verbose: z.boolean().optional().describe('항목별 자료도 함께 (기본 false)') },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (a) => run(async () => {
    const items = await runChecks(cfg);
    const res = ok({ items }, formatChecks(items));
    if (!a.verbose) res.content = [{ type: 'text', text: formatChecks(items) }];
    return res;
  }));
}
