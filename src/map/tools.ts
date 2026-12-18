import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { MapService, DIRECTIONS_OPTIONS, type Point, type PointInput } from './service.js';
import { routeLinks } from './links.js';
import { ok, run, ToolError } from '../util.js';

export const pointSchema = z.union([
  z.string().describe('주소 · 장소 이름 · "위도,경도"'),
  z.object({ lat: z.number(), lng: z.number(), name: z.string().optional() }),
]);

export async function mustResolve(map: MapService, input: PointInput, what: string): Promise<Point> {
  const p = await map.resolve(input);
  if (!p) throw new ToolError('PLACE_NOT_FOUND', `${what} 장소를 찾지 못했어`);
  return p;
}

export function registerMapTools(server: McpServer, map: MapService) {
  if (map.hasMaps) {
    server.registerTool('map_geocode', {
      title: '주소 → 좌표',
      description: '주소를 좌표(위도 · 경도)로 바꾼다. 도로명 · 지번 주소를 받는다. 가게 · 건물 이름은 place_search를 쓴다.',
      inputSchema: { address: z.string().min(1) },
      annotations: { readOnlyHint: true, openWorldHint: true },
    }, async (a) => run(async () => {
      const hits = await map.geocode(a.address);
      return ok({ count: hits.length, results: hits.slice(0, 10) });
    }));

    server.registerTool('map_reverse_geocode', {
      title: '좌표 → 주소',
      description: '좌표(위도 · 경도)를 도로명 · 지번 주소로 바꾼다.',
      inputSchema: { lat: z.number(), lng: z.number() },
      annotations: { readOnlyHint: true, openWorldHint: true },
    }, async (a) => run(async () => ok(await map.reverse({ lat: a.lat, lng: a.lng }))));

    server.registerTool('map_driving_route', {
      title: '자동차 길',
      description: '자동차 경로의 거리 · 소요 시간 · 통행료 · 유류비를 돌려준다(실시간 교통 반영). 경유지 5곳까지는 Directions 5, 6~15곳은 Directions 15를 쓴다. 대중교통 · 도보 시간은 계산하지 않고 길찾기 링크만 준다.',
      inputSchema: {
        origin: pointSchema,
        destination: pointSchema,
        waypoints: z.array(pointSchema).max(15).optional(),
        option: z.enum(DIRECTIONS_OPTIONS).optional().describe('trafast 빠른길(기본) · tracomfort 편한길 · traoptimal 최적 · traavoidtoll 무료 우선 · traavoidcaronly 자동차 전용 도로 회피'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    }, async (a) => run(async () => {
      const from = await mustResolve(map, a.origin, '출발지');
      const to = await mustResolve(map, a.destination, '도착지');
      const via: Point[] = [];
      for (const [i, w] of (a.waypoints || []).entries()) via.push(await mustResolve(map, w, `경유지 ${i + 1}`));
      const r = await map.driving(from, to, via, a.option);
      const { durationMs, ...rest } = r;
      void durationMs;
      return ok({ origin: from, destination: to, waypoints: via, ...rest, links: routeLinks(from, to, via) });
    }));
  }

  if (map.hasSearch) {
    server.registerTool('place_search', {
      title: '장소 이름 검색',
      description: '가게 · 기관 · 건물 이름으로 장소를 찾아 주소와 좌표를 돌려준다 (한 번에 1~5곳).',
      inputSchema: {
        query: z.string().min(1),
        display: z.number().int().min(1).max(5).optional().describe('개수 (기본 5)'),
        sort: z.enum(['random', 'comment']).optional().describe('random 정확도순(기본) · comment 리뷰 많은 순'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    }, async (a) => run(async () => {
      const hits = await map.places(a.query, a.display ?? 5, a.sort ?? 'random');
      return ok({ count: hits.length, places: hits });
    }));
  }

  if (map.hasMaps || map.hasSearch) {
    server.registerTool('map_route_links', {
      title: '길찾기 링크',
      description: '네이버 지도 앱에서 자동차 · 대중교통 · 도보 길찾기를 바로 여는 링크(nmap://)와 웹 링크를 돌려준다. 출발지를 비우면 앱이 현재 위치에서 출발한다. 경유지는 자동차 앱 링크에 5곳까지 들어간다. 소요 시간은 계산하지 않는다.',
      inputSchema: { origin: pointSchema.optional(), destination: pointSchema, waypoints: z.array(pointSchema).max(15).optional().describe('자동차 앱 링크에만 들어감 · 앱 링크는 앞 5곳까지') },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, async (a) => run(async () => {
      const from = a.origin ? await mustResolve(map, a.origin, '출발지') : null;
      const to = await mustResolve(map, a.destination, '도착지');
      const via: Point[] = [];
      for (const [i, w] of (a.waypoints || []).entries()) via.push(await mustResolve(map, w, `경유지 ${i + 1}`));
      return ok({ origin: from, destination: to, links: routeLinks(from, to, via) });
    }));
  }
}
