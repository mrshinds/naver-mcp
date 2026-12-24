// 묶음 기능: 일정 → 이동 시간 → 출발 시각
// 달력 일정의 장소를 좌표로 찾고, 자동차 소요 시간을 받아 「몇 시에 나서야 하는지」와 길찾기 링크를 돌려준다.
// 장소가 비었거나 좌표를 못 찾으면 추측하지 않는다. 주소를 아는 쪽이 destination에 넣어 다시 부른다.

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CalendarService } from '../calendar/tools.js';
import { MapService, DIRECTIONS_OPTIONS, type Point } from '../map/service.js';
import { pointSchema, mustResolve } from '../map/tools.js';
import { routeLinks, searchLinks } from '../map/links.js';
import { formatInTz } from '../calendar/ics.js';
import { pickStart, type Base, type Start } from './origin.js';
import { ok, run } from '../util.js';

// 못 찾았을 때 다음에 할 일 (도구를 부르는 쪽에 주는 안내)
const NEXT = '이 장소의 도로명 주소를 알면 destination에 넣어 다시 불러요. 따로 찾은 주소라면 사용자에게 그 주소를 보여 주고 맞는지 확인해요. 모르면 search의 링크를 사용자에게 주고 네이버 지도에서 찾게 해요.';

// 무엇으로 계산했는지 한 줄로
function basisOf(to: Point, given: boolean): string | null {
  if (to.place) return `자주 가는 곳 「${to.place}」의 주소로 계산했어요`;
  return given ? '일정에 적힌 장소 대신 따로 받은 도착지로 계산했어요' : null;
}

export function registerDepartureTool(server: McpServer, cal: CalendarService, map: MapService, tz: string, cfg: Base) {
  server.registerTool('plan_departure', {
    title: '출발 시각 알아보기',
    description: `캘린더 일정 하나의 장소까지 자동차로 걸리는 시간을 구해 몇 시에 나서야 하는지 알려 주고, 자동차, 대중교통, 도보 길찾기 링크도 함께 만들어요. 일정에 주소가 아니라 가게나 회의실 이름만 있으면 destination에 주소를 넣어요. 출발지를 비우면 설정해 둔 출발지나 「집」으로 등록한 곳에서 출발해요.${cfg.work ? ' 근무 시간에 시작하는 일정은 「회사」에서 출발하는 것으로 계산하니, 그날 쉬거나 재택이면 origin을 넣어요.' : ''} 걸리는 시간은 지금 교통 상황 기준이라 실제로 나설 때는 달라질 수 있어요.`,
    inputSchema: {
      eventId: z.string().describe('calendar_events가 돌려준 eventId'),
      date: z.string().optional().describe('반복 일정이면 그날(YYYY-MM-DD). 비우면 앞으로 다가올 첫 번째 일정'),
      origin: pointSchema.optional().describe('출발지 (비우면 위에 적은 기본 출발지)'),
      destination: pointSchema.optional().describe('도착지 (비우면 일정에 적힌 장소)'),
      bufferMin: z.number().int().min(0).max(180).optional().describe('여유 시간(분, 기본값 10)'),
      option: z.enum(DIRECTIONS_OPTIONS).optional(),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (a) => run(async () => {
    const { cal: c, view, recurring } = await cal.occurrence(a.eventId, a.date);
    const event = { calendar: c.name, title: view.title, start: view.start, end: view.end, allDay: view.allDay, location: view.location, recurring };

    const given = a.destination !== undefined;
    let to: Point | null;
    if (a.destination !== undefined) {
      to = await mustResolve(map, a.destination, '도착지');
    } else {
      if (!view.location) {
        return ok({ status: 'PLACE_NOT_FOUND', message: '장소를 찾지 못했어요. 일정에 장소가 비어 있어요.', next: NEXT, event });
      }
      to = await map.resolveEvent(view.location);
      if (!to) {
        return ok({ status: 'PLACE_NOT_FOUND', message: '장소를 찾지 못했어요. 일정에 적힌 장소가 도로명 주소가 아니면 위치를 찾지 못해요.', next: NEXT, search: searchLinks(view.location), event });
      }
    }
    const buffer = a.bufferMin ?? 10;
    const start: Start = a.origin !== undefined
      ? { at: await mustResolve(map, a.origin, '출발지') }
      : await pickStart(map, view.allDay ? { ...cfg, work: null } : cfg, tz, { to, startMs: view.startMs, bufferMin: buffer, option: a.option });
    const from = start.at;
    const route = start.route ?? await map.driving(from, to, [], a.option);
    const links = routeLinks(from, to);
    const basis = basisOf(to, given);
    const base = {
      ...(basis ? { basis } : {}),
      ...(start.basis ? { originBasis: start.basis } : {}),
      event,
      origin: from,
      destination: to,
      drive: { distanceKm: route.distanceKm, durationMin: route.durationMin, tollFare: route.tollFare, option: route.option, queriedAt: route.queriedAt },
      bufferMin: buffer,
      links,
    };
    if (view.allDay) {
      return ok({ status: 'ALL_DAY', message: '종일 일정이라 나설 시각을 정할 수 없어요. 이동 시간과 길찾기 링크만 알려 드려요.', ...base });
    }
    // 화면에 보여 주는 분(durationMin)으로 계산해야 「22분 + 여유 10분」과 출발 시각이 맞는다. 내림은 초가 붙은 일정 때문
    const leaveMs = Math.floor((view.startMs - (route.durationMin + buffer) * 60000) / 60000) * 60000;
    const leaveBy = formatInTz(leaveMs, tz);
    const late = leaveMs < Date.now();
    return ok({
      status: late ? 'ALREADY_LATE' : 'OK',
      leaveBy,
      message: `${leaveBy.slice(11, 16)}에는 나서야 해요 (자동차로 약 ${route.durationMin}분, 여유 ${buffer}분)${late ? '. 이미 그 시각이 지났어요' : ''}`,
      ...base,
      note: '걸리는 시간은 조회한 때의 교통 상황 기준이에요',
    });
  }));
}
