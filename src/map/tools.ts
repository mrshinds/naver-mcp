import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { MapService, DIRECTIONS_OPTIONS, OPTION_LABEL, type DirectionsOption, type Point, type PointInput } from './service.js';
import { APP_VIA_MAX, routeLinks, searchLinks, webLink, type Mode } from './links.js';
import { openInBrowser } from './open.js';
import { ok, run, ToolError } from '../util.js';

export const pointSchema = z.union([
  z.string().describe('주소나 "위도,경도", 자주 가는 곳으로 등록한 이름. 등록하지 않은 가게나 건물 이름으로는 찾지 못해요'),
  z.object({ lat: z.number(), lng: z.number(), name: z.string().optional() }),
]);

export async function mustResolve(map: MapService, input: PointInput, what: string): Promise<Point> {
  const p = await map.resolve(input);
  if (!p) throw new ToolError('PLACE_NOT_FOUND', `${what} 장소를 찾지 못했어요. 가게나 건물 이름 대신 도로명 주소를 넣어 주세요. 주소를 모르면 map_search_link로 네이버 지도에서 찾는 링크를 만들 수 있어요.`);
  return p;
}

const OPTION_HELP = 'trafast 빠른길(기본값), tracomfort 편한길, traoptimal 최적, traavoidtoll 무료 우선, traavoidcaronly 자동차 전용 도로 피하기';

async function resolveAll(map: MapService, a: { origin: PointInput; destination: PointInput; waypoints?: PointInput[] }) {
  const from = await mustResolve(map, a.origin, '출발지');
  const to = await mustResolve(map, a.destination, '도착지');
  const via: Point[] = [];
  for (const [i, w] of (a.waypoints || []).entries()) via.push(await mustResolve(map, w, `경유지 ${i + 1}`));
  return { from, to, via };
}

export function registerMapTools(server: McpServer, map: MapService, { openBrowser = false } = {}) {
  if (map.hasMaps) {
    server.registerTool('map_geocode', {
      title: '주소로 위치 찾기',
      description: '주소로 위치(위도, 경도)를 찾아요. 도로명 주소와 지번 주소를 받아요. 가게나 건물 이름으로는 찾지 못해요.',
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
      description: '자동차로 가는 길의 거리, 걸리는 시간, 통행료, 유류비, 막히는 도로를 알려 줘요. 실시간 교통 상황을 반영해요. 경유지는 15곳까지 넣을 수 있어요. 대중교통과 도보 시간은 계산하지 않고 길찾기 링크만 만들어요.',
      inputSchema: {
        origin: pointSchema,
        destination: pointSchema,
        waypoints: z.array(pointSchema).max(15).optional(),
        option: z.enum(DIRECTIONS_OPTIONS).optional().describe(OPTION_HELP),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    }, async (a) => run(async () => {
      const { from, to, via } = await resolveAll(map, a);
      const r = await map.driving(from, to, via, a.option);
      return ok({ origin: from, destination: to, waypoints: via, ...r, links: routeLinks(from, to, via) });
    }));

    server.registerTool('map_compare_routes', {
      title: '길 비교하기',
      description: '같은 출발지와 도착지를 길 종류 두세 가지로 찾아 시간, 거리, 통행료, 유류비, 막히는 도로를 나란히 알려 줘요. 유료 도로를 탈지 고민할 때 써요. 지금 교통 상황 기준이에요.',
      inputSchema: {
        origin: pointSchema,
        destination: pointSchema,
        waypoints: z.array(pointSchema).max(15).optional(),
        options: z.array(z.enum(DIRECTIONS_OPTIONS)).min(2).max(3).optional().describe(`비교할 길 종류 (기본값 trafast, traoptimal, traavoidtoll). ${OPTION_HELP}`),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    }, async (a) => run(async () => {
      const { from, to, via } = await resolveAll(map, a);
      const options = [...new Set<DirectionsOption>(a.options ?? ['trafast', 'traoptimal', 'traavoidtoll'])];
      const got = await map.drives(from, to, via, options);
      const routes = got.map((d, i) => {
        const { api, queriedAt, fuelBasis, ...rest } = d;
        void api; void queriedAt; void fuelBasis;
        const twin = got.slice(0, i).find((e) => e.distanceKm === d.distanceKm && e.durationMin === d.durationMin && e.tollFare === d.tollFare);
        return { label: OPTION_LABEL[d.option], ...rest, ...(twin ? { sameAs: twin.option } : {}) };
      });
      return ok({
        origin: from,
        destination: to,
        waypoints: via,
        routes,
        fastest: got.reduce((x, y) => (y.durationMin < x.durationMin ? y : x)).option,
        ...(got.every((d) => d.tollFare !== null) ? { lowestToll: got.reduce((x, y) => (y.tollFare! < x.tollFare! ? y : x)).option } : {}),
        ...(got[0].fuelBasis ? { fuelBasis: got[0].fuelBasis } : {}),
        queriedAt: got[0].queriedAt,
        note: '조회한 때의 교통 상황 기준이에요. sameAs가 있으면 그 길과 같은 길이에요.',
      });
    }));

    server.registerTool('map_search_link', {
      title: '가게 이름으로 지도 열기',
      description: '가게나 건물 이름으로 네이버 지도에서 찾는 링크를 만들어요. 주소를 몰라 길을 찾지 못할 때 써요. 검색 결과는 네이버 지도에서만 보이고 여기로 오지 않아요. 사용자가 주소를 알려 주면 그 주소로 길을 찾아요.',
      inputSchema: { name: z.string().min(1).max(100).describe('가게나 건물 이름. 지역을 함께 넣으면 더 잘 찾아요') },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, async (a) => run(async () => ok({ name: a.name, links: searchLinks(a.name) })));

    if (openBrowser) {
      server.registerTool('map_open', {
        title: '네이버 지도 창 열기',
        description: 'naver-mcp를 설치한 컴퓨터의 브라우저에 네이버 지도를 열어 경로를 보여 줘요. 「경로 보여 줘」, 「지도로 보여 줘」라고 하면 써요. 길찾기는 destination을, 가게나 건물 이름으로 찾을 때는 search를 넣어요. 사용자가 보여 달라고 하지 않았으면 쓰지 않아요. 휴대폰에서 물었다면 창이 컴퓨터에 열리니 결과의 링크를 알려 줘요.',
        inputSchema: {
          search: z.string().min(1).max(100).optional().describe('네이버 지도에서 찾을 이름'),
          origin: pointSchema.optional().describe('출발지'),
          destination: pointSchema.optional().describe('도착지'),
          waypoints: z.array(pointSchema).max(APP_VIA_MAX).optional().describe('경유지. 자동차 길에만 넣을 수 있어요'),
          mode: z.enum(['car', 'transit', 'walk']).optional().describe('자동차(기본값), 대중교통, 도보'),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      }, async (a) => run(async () => {
        if (!!a.search === (a.destination !== undefined)) throw new ToolError('BAD_INPUT', 'search와 destination 중 하나만 넣어 주세요');
        let url: string;
        if (a.search) {
          url = searchLinks(a.search).web;
        } else {
          const from = a.origin !== undefined ? await mustResolve(map, a.origin, '출발지') : null;
          const to = await mustResolve(map, a.destination!, '도착지');
          const mode: Record<string, Mode> = { car: 'car', transit: 'public', walk: 'walk' };
          if (a.waypoints?.length && (a.mode ?? 'car') !== 'car') throw new ToolError('BAD_INPUT', '경유지는 자동차 길에만 넣을 수 있어요');
          const via: Point[] = [];
          for (const [i, w] of (a.waypoints ?? []).entries()) via.push(await mustResolve(map, w, `경유지 ${i + 1}`));
          url = webLink(mode[a.mode ?? 'car'], from, to, via);
        }
        await openInBrowser(url);
        return ok({ opened: true, url, note: 'naver-mcp를 설치한 컴퓨터의 브라우저에 열었어요' });
      }));
    }

    server.registerTool('map_route_links', {
      title: '길찾기 링크 만들기',
      description: '네이버 지도 앱에서 자동차, 대중교통, 도보, 자전거 길찾기를 바로 여는 링크(nmap://)와 웹 링크를 만들어요. navigation은 지금 위치에서 내비 안내를 바로 시작해요. 출발지를 비우면 앱이 지금 위치에서 출발해요. 자동차 앱 링크에는 경유지가 5곳까지 들어가요. 걸리는 시간은 계산하지 않아요.',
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
