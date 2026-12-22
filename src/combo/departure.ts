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
    title: '출발 시각 알아보기',
    description: `캘린더 일정 하나의 장소까지 자동차로 걸리는 시간을 구해 몇 시에 나서야 하는지 알려 주고, 자동차, 대중교통, 도보 길찾기 링크도 함께 만들어요. 출발지를 비우면 ${home ? '설정해 둔 출발지(NAVER_MCP_HOME)' : 'NAVER_MCP_HOME'}에서 출발해요. 걸리는 시간은 지금 교통 상황 기준이라 실제로 나설 때는 달라질 수 있어요.`,
    inputSchema: {
      eventId: z.string().describe('calendar_events가 돌려준 eventId'),
      date: z.string().optional().describe('반복 일정이면 그날(YYYY-MM-DD). 비우면 앞으로 다가올 첫 번째 일정'),
      origin: pointSchema.optional().describe('출발지 (비우면 설정해 둔 출발지)'),
      bufferMin: z.number().int().min(0).max(180).optional().describe('여유 시간(분, 기본값 10)'),
      option: z.enum(DIRECTIONS_OPTIONS).optional(),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (a) => run(async () => {
    const { cal: c, view, recurring } = await cal.occurrence(a.eventId, a.date);
    const event = { calendar: c.name, title: view.title, start: view.start, end: view.end, allDay: view.allDay, location: view.location, recurring };

    if (!view.location) {
      return ok({ status: 'PLACE_NOT_FOUND', message: '장소를 찾지 못했어요. 일정에 장소가 비어 있어요.', event });
    }
    const to = await map.resolve(view.location);
    if (!to) {
      return ok({ status: 'PLACE_NOT_FOUND', message: '장소를 찾지 못했어요. 일정에 적힌 장소가 주소가 아니면 위치를 찾지 못해요. 도로명 주소를 적어 주세요.', event });
    }
    const originInput = a.origin ?? home;
    if (!originInput) throw new ToolError('BAD_INPUT', '출발지가 없어요. origin을 넣거나 설정에서 출발지를 정해 주세요.');
    const from = await map.resolve(originInput);
    if (!from) throw new ToolError('PLACE_NOT_FOUND', '출발지를 찾지 못했어요');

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
