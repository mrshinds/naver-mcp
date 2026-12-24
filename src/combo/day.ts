// 묶음 기능: 하루 일정 → 일정 사이 이동 시간 → 나설 시각과 시간이 모자란 구간
// 장소를 모르는 일정은 추측하지 않고 따로 알려 준다.

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CalendarService } from '../calendar/tools.js';
import { MapService, DIRECTIONS_OPTIONS, type Point } from '../map/service.js';
import { pointSchema, mustResolve } from '../map/tools.js';
import { routeLinks, searchLinks } from '../map/links.js';
import { formatInTz, todayIn } from '../calendar/ics.js';
import { homeInput, needOrigin, pickStart, WORK_PLACE, type Base, type Start } from './origin.js';
import { ok, run, ToolError } from '../util.js';

const ONLINE = /^\s*https?:\/\/|zoom|webex|google\s*meet|teams|온라인|화상|비대면/i;
const MAX_LEGS = 15;
const MIN = 60000;
const hm = (iso: string) => iso.slice(11, 16);
const same = (a: Point, b: Point) => Math.abs(a.lat - b.lat) < 1e-5 && Math.abs(a.lng - b.lng) < 1e-5;

type Status = 'OK' | 'TIGHT' | 'SHORT' | 'OVERLAP' | 'NO_ROUTE';

export function registerDayTool(server: McpServer, cal: CalendarService, map: MapService, tz: string, cfg: Base) {
  server.registerTool('plan_day', {
    title: '하루 동선 보기',
    description: `하루 일정을 시간순으로 이어, 일정 사이마다 자동차로 걸리는 시간과 나설 시각을 구하고 이동 시간이 모자란 구간을 알려 줘요. 「내일 일정 이동 괜찮아?」라고 물으면 써요. 첫 출발지를 비우면 설정해 둔 출발지나 「집」으로 등록한 곳에서 출발해요.${cfg.work ? ' 첫 일정이 근무 시간에 시작하면 「회사」에서 출발하는 것으로 계산하니, 그날 쉬거나 재택이면 origin을 넣어요.' : ''} 주소를 모르는 일정은 unplaced로 따로 알려 주니, 주소를 알면 places에 넣어 다시 불러요. 시간은 지금 교통 상황 기준이에요.`,
    inputSchema: {
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD (기본값 오늘)'),
      origin: pointSchema.optional().describe('첫 출발지 (비우면 위에 적은 기본 출발지)'),
      bufferMin: z.number().int().min(0).max(180).optional().describe('구간마다 둘 여유 시간(분, 기본값 10)'),
      returnTo: pointSchema.optional().describe('마지막 일정 뒤에 돌아갈 곳. 넣으면 도착 시각도 알려 줘요'),
      places: z.array(z.object({ eventId: z.string(), destination: pointSchema })).max(30).optional().describe('일정에 주소가 없을 때 쓸 장소'),
      calendars: z.array(z.string()).min(1).max(20).optional().describe('볼 캘린더 이름이나 key 목록 (비우면 모든 캘린더). 가족 일정이나 메모용 캘린더를 빼고 볼 때 써요'),
      option: z.enum(DIRECTIONS_OPTIONS).optional(),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (a) => run(async () => {
    const date = a.date ?? todayIn(tz);
    const buffer = a.bufferMin ?? 10;
    const lists = await Promise.all((a.calendars ? [...new Set(a.calendars)] : [undefined]).map((calendar) => cal.events({ calendar, start: date, end: date, limit: 200 })));
    const events = lists.flatMap((l) => l.events).sort((x, y) => Date.parse(x.start) - Date.parse(y.start));
    const timed = events.filter((e) => !e.allDay && e.start.slice(0, 10) === date && e.status !== 'CANCELLED');
    const allDay = events.filter((e) => e.allDay).map((e) => ({ title: e.title, location: e.location }));
    if (a.origin === undefined && !cfg.work && !homeInput(map, cfg)) throw needOrigin();

    const given = new Map((a.places ?? []).map((p) => [p.eventId, p.destination]));
    const unplaced: Record<string, unknown>[] = [];
    const stops: { e: (typeof timed)[number]; at: Point }[] = [];
    const found = new Map<string, Point | null>();
    for (const e of timed) {
      const base = { eventId: e.eventId, title: e.title, start: e.start, end: e.end };
      const input = given.get(e.eventId);
      if (input !== undefined) { stops.push({ e, at: await mustResolve(map, input, `「${e.title}」`) }); continue; }
      if (!e.location) { unplaced.push({ ...base, reason: '일정에 장소가 비어 있어요' }); continue; }
      if (ONLINE.test(e.location)) { unplaced.push({ ...base, reason: '온라인 일정으로 보여 이동에서 뺐어요', online: true }); continue; }
      if (!found.has(e.location)) found.set(e.location, await map.resolveEvent(e.location));
      const at = found.get(e.location);
      if (!at) { unplaced.push({ ...base, location: e.location, reason: '장소를 찾지 못했어요', search: searchLinks(e.location) }); continue; }
      stops.push({ e, at });
    }
    if (stops.length > MAX_LEGS) throw new ToolError('BAD_INPUT', `장소가 있는 일정이 ${stops.length}개예요. 한 번에 ${MAX_LEGS}개까지 계산하니 calendars로 캘린더를 골라 주세요.`);
    if (!stops.length) {
      return ok({ status: 'NO_PLACES', date, message: timed.length ? '장소를 아는 일정이 없어 이동 시간을 계산하지 못했어요' : '시각이 정해진 일정이 없어요', unplaced, allDay });
    }

    const start: Start = a.origin !== undefined
      ? { at: await mustResolve(map, a.origin, '출발지') }
      : await pickStart(map, cfg, tz, { to: stops[0].at, startMs: Date.parse(stops[0].e.start), bufferMin: buffer, option: a.option });
    const first = start.at;
    const drive = async (from: Point, to: Point) => {
      if (same(from, to)) return { durationMin: 0, distanceKm: 0, tollFare: 0, slowRoads: [] };
      try {
        const { durationMin, distanceKm, tollFare, slowRoads } = await map.driving(from, to, [], a.option);
        return { durationMin, distanceKm, tollFare, slowRoads };
      } catch (err) {
        if (err instanceof ToolError && err.code === 'NO_ROUTE') return err.message;
        throw err;
      }
    };

    const legs: Record<string, unknown>[] = [];
    const count: Record<Status, number> = { OK: 0, TIGHT: 0, SHORT: 0, OVERLAP: 0, NO_ROUTE: 0 };
    let prev: { at: Point; title: string | null; endMs: number | null } = { at: first, title: start.work ? WORK_PLACE : null, endMs: null };
    for (const [i, { e, at }] of stops.entries()) {
      const startMs = Date.parse(e.start);
      const d = i === 0 && start.route ? start.route : await drive(prev.at, at);
      const gapMin = prev.endMs === null ? null : Math.floor((startMs - prev.endMs) / MIN);
      let status: Status;
      let message: string;
      let leaveBy: string | null = null;
      if (gapMin !== null && gapMin < 0) {
        status = 'OVERLAP';
        message = '앞 일정과 시간이 겹쳐요';
      } else if (typeof d === 'string') {
        status = 'NO_ROUTE';
        message = d;
      } else {
        const need = d.durationMin;
        leaveBy = formatInTz(Math.floor((startMs - (need + (need ? buffer : 0)) * MIN) / MIN) * MIN, tz);
        if (gapMin !== null && need > gapMin) {
          status = 'SHORT';
          message = `이동 시간이 ${need - gapMin}분 모자라요 (이동 ${need}분, 비는 시간 ${gapMin}분)`;
        } else if (gapMin !== null && need && need + buffer > gapMin) {
          status = 'TIGHT';
          message = `이동은 되지만 여유가 ${gapMin - need}분뿐이에요. 앞 일정이 끝나면 바로 나서야 해요`;
        } else {
          status = 'OK';
          message = need ? `${hm(leaveBy)}에는 나서야 해요 (자동차로 약 ${need}분, 여유 ${buffer}분)` : '같은 장소라 이동하지 않아요';
        }
      }
      count[status]++;
      legs.push({
        from: prev.title ?? '출발지',
        to: { eventId: e.eventId, title: e.title, start: e.start, end: e.end, location: at },
        status,
        message,
        ...(status === 'OVERLAP' ? {} : { leaveBy }),
        gapMin,
        ...(typeof d === 'string' ? {} : { drive: { durationMin: d.durationMin, distanceKm: d.distanceKm, tollFare: d.tollFare, slowRoads: d.slowRoads } }),
      });
      // 겹친 일정은 더 늦게 끝나는 쪽에서 다음으로 움직인다
      const endMs = Date.parse(e.end);
      if (prev.endMs === null || endMs >= prev.endMs) prev = { at, title: e.title, endMs };
    }

    let back: Record<string, unknown> | null = null;
    if (a.returnTo !== undefined) {
      const to = await mustResolve(map, a.returnTo, '돌아갈 곳');
      const d = await drive(prev.at, to);
      back = typeof d === 'string' ? { from: prev.title, to, message: d } : { from: prev.title, to, drive: d, arriveBy: formatInTz(prev.endMs! + d.durationMin * MIN, tz) };
    }

    const bad = count.SHORT + count.OVERLAP;
    const points = [first, ...stops.map((s) => s.at)].filter((p, i, all) => !i || !same(p, all[i - 1]));
    const message = [
      bad ? `시간이 모자라거나 겹치는 구간이 ${bad}곳 있어요` : count.TIGHT ? `여유가 적은 구간이 ${count.TIGHT}곳 있어요` : count.NO_ROUTE ? '길을 찾지 못한 구간이 있어요' : '이동 시간이 모두 넉넉해요',
      unplaced.some((u) => !u.online) ? `장소를 모르는 일정 ${unplaced.filter((u) => !u.online).length}개는 빼고 계산했어요` : '',
    ].filter(Boolean).join('. ');
    return ok({
      status: bad ? 'SHORT' : count.TIGHT ? 'TIGHT' : count.NO_ROUTE ? 'NO_ROUTE' : 'OK',
      date,
      message,
      origin: first,
      ...(start.basis ? { originBasis: start.basis } : {}),
      legs,
      ...(back ? { return: back } : {}),
      unplaced,
      allDay,
      bufferMin: buffer,
      ...(points.length > 1 ? { links: { car: routeLinks(points[0], points.at(-1)!, points.slice(1, -1)).car } } : {}),
      note: '걸리는 시간은 조회한 때의 교통 상황 기준이라 실제로 나설 때는 달라질 수 있어요. 지도로 보여 달라고 하면 map_open에 출발지와 일정 장소를 차례로 넣어요.',
    });
  }));
}
