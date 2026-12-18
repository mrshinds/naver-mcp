// 묶음 기능: 일정 → 이동 시간 → 출발 시각
// 달력 일정의 장소를 좌표로 찾고, 자동차 소요 시간을 받아 「몇 시에 나서야 하는지」와 길찾기 링크를 돌려준다.
// 장소가 비었거나 좌표를 못 찾으면 추측하지 않는다.

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CalendarService } from '../calendar/tools.js';
import { MapService, DIRECTIONS_OPTIONS } from '../map/service.js';
import { pointSchema } from '../map/tools.js';
import { routeLinks } from '../map/links.js';
import { formatInTz } from '../calendar/ics.js';
import { ok, run, ToolError } from '../util.js';

export function registerDepartureTool(server: McpServer, cal: CalendarService, map: MapService, tz: string, home: string | null) {
  server.registerTool('plan_departure', {
    title: '일정 → 출발 시각',
    description: `달력 일정 하나의 장소까지 자동차로 걸리는 시간을 구해 몇 시에 나서야 하는지 알려 주고, 자동차 · 대중교통 · 도보 길찾기 링크를 함께 준다. 출발지를 비우면 ${home ? '설정해 둔 집(NAVER_MCP_HOME)' : 'NAVER_MCP_HOME'}에서 출발한다. 소요 시간은 지금 교통 상황 기준이라 실제 출발 시각에는 달라질 수 있다.`,
    inputSchema: {
      eventId: z.string().describe('calendar_events가 준 eventId'),
      date: z.string().optional().describe('반복 일정이면 그날(YYYY-MM-DD). 비우면 앞으로 첫 번째'),
      origin: pointSchema.optional().describe('출발지 (비우면 집)'),
      bufferMin: z.number().int().min(0).max(180).optional().describe('여유 시간(분, 기본 10)'),
      option: z.enum(DIRECTIONS_OPTIONS).optional(),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (a) => run(async () => {
    const { cal: c, view, recurring } = await cal.occurrence(a.eventId, a.date);
    const event = { calendar: c.name, title: view.title, start: view.start, end: view.end, allDay: view.allDay, location: view.location, recurring };

    if (!view.location) {
      return ok({ status: 'PLACE_NOT_FOUND', message: '장소를 찾지 못했어 (일정에 장소가 비어 있어)', event });
    }
    const to = await map.resolve(view.location);
    if (!to) {
      return ok({ status: 'PLACE_NOT_FOUND', message: '장소를 찾지 못했어 (일정의 장소로 좌표를 찾지 못했어)', event });
    }
    const originInput = a.origin ?? home;
    if (!originInput) throw new ToolError('BAD_INPUT', '출발지가 없어. origin을 주거나 NAVER_MCP_HOME을 정해 줘');
    const from = await map.resolve(originInput);
    if (!from) throw new ToolError('PLACE_NOT_FOUND', '출발지 장소를 찾지 못했어');

    const route = await map.driving(from, to, [], a.option);
    const buffer = a.bufferMin ?? 10;
    const links = routeLinks(from, to);
    const base = {
      event,
      origin: from,
      destination: to,
      drive: { distanceKm: route.distanceKm, durationMin: route.durationMin, tollFare: route.tollFare, option: route.option, queriedAt: route.queriedAt },
      bufferMin: buffer,
      links,
    };
    if (view.allDay) {
      return ok({ status: 'ALL_DAY', message: '종일 일정이라 출발 시각을 정할 수 없어. 이동 시간과 링크만 줄게', ...base });
    }
    // 분 단위로 내림 (초까지 보여 주면 읽기 어렵고 늦을 수 있어서)
    const leaveMs = Math.floor((view.startMs - route.durationMs - buffer * 60000) / 60000) * 60000;
    const leaveBy = formatInTz(leaveMs, tz);
    const late = leaveMs < Date.now();
    return ok({
      status: late ? 'ALREADY_LATE' : 'OK',
      leaveBy,
      message: `${leaveBy.slice(11, 16)}에는 나서야 해 (자동차 약 ${route.durationMin}분 + 여유 ${buffer}분)${late ? ' — 이미 그 시각이 지났어' : ''}`,
      ...base,
      note: '소요 시간은 조회 시점의 교통 상황 기준이야',
    });
  }));
}
