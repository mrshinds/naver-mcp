// 출발지를 말하지 않았을 때 어디서 출발하는 것으로 볼지 정한다.
//   1) 근무 시간에 시작하는 일정이고 「회사」가 등록돼 있으면 회사
//   2) 설정의 출발지 주소
//   3) 「집」으로 등록한 곳

import type { Config, WorkHours } from '../config.js';
import type { MapService, DirectionsOption, Drive, Point } from '../map/service.js';
import { mustResolve } from '../map/tools.js';
import { formatInTz } from '../calendar/ics.js';
import { ToolError } from '../util.js';

export type Base = Pick<Config, 'home' | 'work'>;
export const WORK_PLACE = '회사';
const HOME_PLACE = '집';
const MIN = 60000;

const same = (a: Point, b: Point) => Math.abs(a.lat - b.lat) < 1e-5 && Math.abs(a.lng - b.lng) < 1e-5;

// 그 시각이 근무 시간이면 그날 근무를 시작한 시각을, 아니면 null을 돌려준다
export function workStart(work: WorkHours, atMs: number, tz: string): number | null {
  const iso = formatInTz(atMs, tz);
  const min = Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16));
  const day = new Date(`${iso.slice(0, 10)}T00:00:00Z`).getUTCDay();
  if (!work.days.includes(day) || min < work.startMin || min >= work.endMin) return null;
  return atMs - (min - work.startMin) * MIN;
}

export const homeInput = (map: MapService, base: Base) => base.home ?? (map.savedPlace(HOME_PLACE) ? HOME_PLACE : null);
export const needOrigin = () => new ToolError('BAD_INPUT', '출발지가 없어요. origin을 넣거나, 「집」을 등록하거나, 설정에서 출발지를 정해 주세요.');

export interface Start { at: Point; basis?: string; work?: true; route?: Drive }

export async function pickStart(map: MapService, base: Base, tz: string, q: { to: Point; startMs: number; bufferMin: number; option?: DirectionsOption }): Promise<Start> {
  let basis: string | undefined;
  const opened = base.work ? workStart(base.work, q.startMs, tz) : null;
  if (opened !== null) {
    if (!map.savedPlace(WORK_PLACE)) {
      basis = '근무 시간 일정이지만 「회사」가 등록돼 있지 않아 평소 출발지에서 계산했어요';
    } else {
      const office = await mustResolve(map, WORK_PLACE, '회사');
      // 회사에서 열리는 일정은 회사로 가는 길을 물은 것이라 평소 출발지에서 계산한다
      if (!same(office, q.to)) {
        const route = await map.driving(office, q.to, [], q.option).catch((err) => {
          if (err instanceof ToolError && err.code === 'NO_ROUTE') return undefined;
          throw err;
        });
        // 근무를 시작하기 전에 나서야 하면 아직 회사에 있을 때가 아니다
        if (!route || q.startMs - (route.durationMin + q.bufferMin) * MIN >= opened) {
          return { at: office, basis: `근무 시간 일정이라 「${WORK_PLACE}」에서 출발하는 것으로 계산했어요`, work: true, ...(route ? { route } : {}) };
        }
      }
    }
  }
  const home = homeInput(map, base);
  if (!home) throw needOrigin();
  return { at: await mustResolve(map, home, '출발지'), ...(basis ? { basis } : {}) };
}
