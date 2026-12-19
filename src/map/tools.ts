import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { MapService, DIRECTIONS_OPTIONS, type Point, type PointInput } from './service.js';
import { routeLinks } from './links.js';
import { ok, run, ToolError } from '../util.js';

export const pointSchema = z.union([
  z.string().describe('주소, 장소 이름, "위도,경도" 중 하나'),
  z.object({ lat: z.number(), lng: z.number(), name: z.string().optional() }),
]);

export async function mustResolve(map: MapService, input: PointInput, what: string): Promise<Point> {
  const p = await map.resolve(input);
  if (!p) throw new ToolError('PLACE_NOT_FOUND', `${what} 장소를 찾지 못했어요. 주소나 가게 이름을 조금 더 자세히 넣어 주세요.`);
  return p;
}

export function registerMapTools(server: McpServer, map: MapService) {
  if (map.hasMaps) {
    server.registerTool('map_geocode', {
      title: '주소로 위치 찾기',
      description: '주소로 위치(위도, 경도)를 찾아요. 도로명 주소와 지번 주소를 받아요. 가게나 건물 이름은 place_search로 찾아요.',
      inputSchema: { address: z.string().min(1) },
      annotations: { readOnlyHint: true, openWorldHint: true },
    }, async (a) => run(async () => {
      const hits = await map.geocode(a.address);
      return ok({ count: hits.length, results: hits.slice(0, 10) });
    }));

    server.registerTool('map_reverse_geocode', {
      title: '위치로 주소 찾기',
      description: '위치(위도, 경도)로 도로명 주소와 지번 주소를 찾아요.',
      inputSchema: { lat: z.number(), lng: z.number() },
      annotations: { readOnlyHint: true, openWorldHint: true },
    }, async (a) => run(async () => ok(await map.reverse({ lat: a.lat, lng: a.lng }))));

    server.registerTool('map_driving_route', {
      title: '자동차 길찾기',
      description: '자동차로 가는 길의 거리, 걸리는 시간, 통행료, 유류비를 알려 줘요. 실시간 교통 상황을 반영해요. 경유지는 15곳까지 넣을 수 있어요. 대중교통과 도보 시간은 계산하지 않고 길찾기 링크만 만들어요.',
      inputSchema: {
        origin: pointSchema,
        destination: pointSchema,
        waypoints: z.array(pointSchema).max(15).optional(),
        option: z.enum(DIRECTIONS_OPTIONS).optional().describe('trafast 빠른길(기본값), tracomfort 편한길, traoptimal 최적, traavoidtoll 무료 우선, traavoidcaronly 자동차 전용 도로 피하기'),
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
      title: '장소 찾기',
      description: '가게, 기관, 건물 이름으로 장소를 찾아 주소와 위치를 알려 줘요. 한 번에 5곳까지 찾아요.',
      inputSchema: {
        query: z.string().min(1),
        display: z.number().int().min(1).max(5).optional().describe('개수 (기본값 5)'),
        sort: z.enum(['random', 'comment']).optional().describe('random 정확도순(기본값), comment 리뷰 많은 순'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    }, async (a) => run(async () => {
      const hits = await map.places(a.query, a.display ?? 5, a.sort ?? 'random');
      return ok({ count: hits.length, places: hits });
    }));
  }

  if (map.hasMaps || map.hasSearch) {
    server.registerTool('map_route_links', {
      title: '길찾기 링크 만들기',
      description: '네이버 지도 앱에서 자동차, 대중교통, 도보 길찾기를 바로 여는 링크(nmap://)와 웹 링크를 만들어요. 출발지를 비우면 앱이 지금 위치에서 출발해요. 자동차 앱 링크에는 경유지가 5곳까지 들어가요. 걸리는 시간은 계산하지 않아요.',
      inputSchema: { origin: pointSchema.optional(), destination: pointSchema, waypoints: z.array(pointSchema).max(15).optional().describe('자동차 앱 링크에만 들어가요. 앱 링크에는 앞 5곳까지') },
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
