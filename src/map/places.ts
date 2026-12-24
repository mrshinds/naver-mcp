// 자주 가는 곳: 대화로 등록한 이름과 주소를 이 컴퓨터의 파일 하나에만 저장한다.
// 좌표와 네이버가 돌려준 결과는 저장하지 않는다. 쓸 때마다 주소로 다시 찾는다.
// 설정 칸(NAVER_MCP_PLACES)에 적은 곳은 읽기만 한다. 이름이 같으면 대화로 등록한 쪽을 쓴다.

import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { placeKey, workHoursText, type Config, type Place } from '../config.js';
import { MapService, parseCoord } from './service.js';
import { ok, run, ToolError } from '../util.js';

export interface SavedPlace extends Place { from: '대화' | '설정' }

const MAX_PLACES = 200;
const isPlace = (p: unknown): p is Place => {
  const x = p as Place | null;
  return typeof x?.name === 'string' && !!x.name.trim() && typeof x.address === 'string' && !!x.address.trim();
};

export class PlaceBook {
  constructor(private file: string, private configured: Place[] = []) {}

  // 다른 창에서 바꾼 것도 바로 보이게 부를 때마다 읽는다
  private read(): Place[] {
    let raw: string;
    try {
      raw = readFileSync(this.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw broken();
    }
    try {
      const list = JSON.parse(raw.replace(/^\uFEFF/, '')).places;
      if (!Array.isArray(list) || !list.every(isPlace)) throw broken();
      return list.map(({ name, address }) => ({ name, address }));
    } catch {
      throw broken(); // 읽지 못한 파일은 덮어쓰지 않는다
    }
  }

  private write(places: Place[]) {
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      writeFileSync(tmp, JSON.stringify({ places: places.map(({ name, address }) => ({ name, address })) }, null, 2) + '\n', { mode: 0o600 });
      renameSync(tmp, this.file);
      chmodSync(this.file, 0o600);
    } catch {
      rmSync(tmp, { force: true });
      throw new ToolError('SAVE_FAILED', '자주 가는 곳을 저장하지 못했어요. 사용자 폴더의 .naver-mcp 폴더에 쓸 수 있는지 확인해 주세요.');
    }
  }

  all(): SavedPlace[] {
    const saved = this.read();
    const keys = new Set(saved.map((p) => placeKey(p.name)));
    return [
      ...saved.map((p) => ({ ...p, from: '대화' as const })),
      ...this.configured.filter((p) => !keys.has(placeKey(p.name))).map((p) => ({ ...p, from: '설정' as const })),
    ];
  }

  // 길찾기에서 쓴다. 파일을 읽지 못해도 설정에 적은 곳은 쓸 수 있게 한다
  usable(): Place[] {
    try { return this.all(); } catch { return this.configured; }
  }

  find(name: string): SavedPlace | null {
    return this.all().find((p) => placeKey(p.name) === placeKey(name)) ?? null;
  }

  // 등록하거나 바꾼다. oldName이 있으면 그 자리에 넣는다
  put(place: Place, oldName = place.name) {
    const list = this.read();
    const i = list.findIndex((p) => placeKey(p.name) === placeKey(oldName));
    if (i >= 0) list[i] = place;
    else if (list.length >= MAX_PLACES) throw new ToolError('BAD_INPUT', `자주 가는 곳은 ${MAX_PLACES}개까지 등록할 수 있어요`);
    else list.push(place);
    this.write(list);
  }

  // 지운 뒤 같은 이름이 설정 칸에 남아 있으면 그 주소를 돌려준다
  remove(name: string): Place | null {
    this.write(this.read().filter((p) => placeKey(p.name) !== placeKey(name)));
    return this.configured.find((p) => placeKey(p.name) === placeKey(name)) ?? null;
  }
}

const broken = () => new ToolError('PLACES_FILE', '저장해 둔 「자주 가는 곳」 파일을 읽지 못했어요. 사용자 폴더의 .naver-mcp/places.json을 고치거나 다른 곳으로 옮긴 뒤 다시 해 주세요.');

function cleanName(raw: string): string {
  const name = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  // eslint-disable-next-line no-control-regex
  if (!name || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name) || parseCoord(name)) {
    throw new ToolError('BAD_INPUT', '이름은 40자 이내로 넣어 주세요');
  }
  return name;
}

// 번지까지 있는 주소인지 본다 (「서울특별시 중구」처럼 넓은 곳은 등록하지 않는다)
const hasNumber = (address: string) => address.split(/\s+/).some((t) => /^(?:산|지하)?\d+(?:-\d+)?(?:번지)?$/.test(t));

export function registerPlaceTools(server: McpServer, map: MapService, book: PlaceBook, cfg: Pick<Config, 'home' | 'work'>) {
  server.registerTool('place_list', {
    title: '자주 가는 곳 보기',
    description: '「회사」, 「집」, 가게 이름처럼 등록해 둔 곳의 이름과 주소를 보여 줘요. from이 「설정」이면 확장 설정에 적은 곳이에요.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => run(async () => {
    const places = book.all();
    return ok({
      count: places.length,
      places,
      origin: cfg.home ? '설정의 「출발지 주소」' : places.some((p) => placeKey(p.name) === '집') ? '「집」' : null,
      workHours: cfg.work ? workHoursText(cfg.work) : null,
    });
  }));

  server.registerTool('place_save', {
    title: '자주 가는 곳 등록하기',
    description: '이름과 주소를 이 컴퓨터에 저장해, 다음부터 주소 대신 그 이름을 쓸 수 있게 해요. 가게 이름도 등록할 수 있고, 일정 장소에 그 이름이 있으면 등록한 주소로 계산해요. 네이버에서 찾은 주소만 등록해요. 주소를 바꾸려면 replace를 true로, 이름을 바꾸려면 newName을 넣어요. 메일이나 일정, 웹에서 본 주소라면 먼저 사용자에게 보여 주고 맞는지 확인해요.',
    inputSchema: {
      name: z.string().min(1).describe('등록할 이름 (예: 회사, 집, 가게 이름)'),
      address: z.string().min(1).max(200).optional().describe('번지까지 있는 도로명 주소나 지번 주소. 이름만 바꿀 때는 비워요'),
      newName: z.string().min(1).optional().describe('이미 등록한 곳의 이름을 바꿀 때 새 이름'),
      replace: z.boolean().optional().describe('같은 이름이 이미 있을 때 주소를 바꿀지 (기본값 false)'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async (a) => run(async () => {
    const name = cleanName(a.name);
    const newName = a.newName === undefined ? null : cleanName(a.newName);
    const address = a.address?.replace(/\s+/g, ' ').trim() || null;
    if (!address && !newName) throw new ToolError('BAD_INPUT', '등록할 주소를 넣어 주세요');
    const before = book.find(name);

    if (newName) {
      if (!before) throw new ToolError('NOT_FOUND', `그 이름으로 등록한 곳이 없어요 (${name}). place_list로 이름을 확인해 주세요.`);
      if (before.from === '설정') throw new ToolError('BAD_INPUT', '확장 설정에 적은 곳이라 여기서는 이름을 바꿀 수 없어요. 설정의 「자주 가는 곳」에서 바꿔 주세요.');
      if (placeKey(newName) !== placeKey(name) && book.find(newName)) throw new ToolError('BAD_INPUT', `이미 등록된 이름이에요 (${newName}). 다른 이름을 써 주세요.`);
    }

    let found: string | null = null;
    if (address) {
      if (parseCoord(address)) throw new ToolError('BAD_INPUT', '좌표는 저장하지 않아요. map_reverse_geocode로 주소를 찾아 사용자에게 확인받은 뒤 그 주소로 등록해 주세요.');
      const hits = await map.candidates(address);
      if (!hits.length) throw new ToolError('PLACE_NOT_FOUND', '네이버에서 이 주소를 찾지 못해 등록하지 않았어요. 가게나 건물 이름 대신 도로명 주소를 넣어 주세요.');
      if (hits.length > 1) {
        return ok({ saved: false, status: 'AMBIGUOUS', message: '비슷한 주소가 여러 곳이라 등록하지 않았어요. 사용자에게 어느 곳인지 물어보고 그 주소로 다시 등록해 주세요.', candidates: hits.slice(0, 5).map((h) => h.address) });
      }
      found = hits[0].address ?? '';
      if (!hasNumber(found) && !hasNumber(hits[0].jibunAddress ?? '')) throw new ToolError('BAD_INPUT', '번지까지 있는 주소가 필요해 등록하지 않았어요. 「세종대로 110」처럼 건물 번호까지 넣어 주세요.');
      if (before && before.address !== address && !a.replace) {
        return ok({ saved: false, status: 'EXISTS', message: `같은 이름이 이미 다른 주소로 등록돼 있어요 (${before.name}). 사용자에게 바꿀지 물어보고, 바꾸려면 replace를 true로 넣어 다시 불러요.`, current: before.address, requested: address });
      }
    }

    const place: Place = { name: newName ?? name, address: address ?? before!.address };
    book.put(place, name);
    const notes = [
      before?.from === '설정' ? '확장 설정에도 같은 이름이 있어요. 앞으로는 지금 등록한 주소를 써요.' : '',
      placeKey(place.name) === '집' && cfg.home ? '출발지를 말하지 않으면 지금처럼 설정의 「출발지 주소」에서 출발해요.' : '',
      placeKey(place.name) === '회사' && !cfg.work ? '확장 설정의 「근무 시간」을 적으면 근무 시간 일정은 회사에서 출발하는 것으로 계산해요.' : '',
    ].filter(Boolean);
    return ok({
      saved: true,
      status: before ? 'UPDATED' : 'ADDED',
      message: before ? '바꾼 내용을 저장했어요' : '새로 등록했어요',
      place,
      ...(found ? { naverAddress: found } : {}),
      ...(notes.length ? { notes } : {}),
    });
  }));

  server.registerTool('place_delete', {
    title: '자주 가는 곳 삭제하기',
    description: '등록해 둔 곳을 삭제해요. 먼저 confirm 없이 불러 삭제할 이름과 주소를 사용자에게 보여 주고, 확인받은 뒤에만 confirm을 true로 넣어 다시 불러요.',
    inputSchema: {
      name: z.string().min(1),
      confirm: z.boolean().optional().describe('사용자가 삭제해도 된다고 답했으면 true'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async (a) => run(async () => {
    const p = book.find(a.name);
    if (!p) throw new ToolError('NOT_FOUND', '그 이름으로 등록한 곳이 없어요. place_list로 이름을 확인해 주세요.');
    if (p.from === '설정') throw new ToolError('BAD_INPUT', '확장 설정에 적은 곳이라 여기서는 삭제할 수 없어요. 설정의 「자주 가는 곳」에서 삭제해 주세요.');
    const place = { name: p.name, address: p.address };
    if (!a.confirm) return ok({ deleted: false, status: 'CONFIRM', message: '아직 삭제하지 않았어요. 사용자에게 이 이름과 주소를 보여 주고 삭제해도 되는지 물어봐 주세요.', place });
    const left = book.remove(p.name);
    return ok({ deleted: true, message: left ? '삭제했어요. 확장 설정에 같은 이름이 남아 있어 앞으로는 그 주소를 써요' : '삭제했어요', place, ...(left ? { remaining: left } : {}) });
  }));
}
