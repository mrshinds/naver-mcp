import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Config } from '../config.js';
import { NaverCalDAV, type Calendar } from './caldav.js';
import { expandResource, viewOf, buildNewIcs, applyUpdate, toUtcMs, todayIn, ruleText, formatInTz, type EventView } from './ics.js';
import { ok, run, clip, ToolError } from '../util.js';

export interface EventRow extends Omit<EventView, 'startMs' | 'endMs'> {
  calendar: string;
  calendarKey: string;
  eventId: string;
  occurrence: string;
  recurring: boolean;
}

const fileOf = (href: string) => {
  const last = href.replace(/\/+$/, '').split('/').pop() || '';
  try { return decodeURIComponent(last); } catch { return last; }
};

export function splitEventId(eventId: string): { calKey: string; file: string } {
  const i = eventId.indexOf('/');
  if (i <= 0 || i === eventId.length - 1) throw new ToolError('BAD_INPUT', 'eventId 형식이 아니야 (calendar_events가 준 eventId를 그대로 줘)');
  return { calKey: eventId.slice(0, i), file: eventId.slice(i + 1) };
}

export class CalendarService {
  dav: NaverCalDAV;
  constructor(private cfg: NonNullable<Config['calendar']>, private tz: string, fetchImpl?: typeof fetch) {
    this.dav = new NaverCalDAV({ user: cfg.user, password: cfg.password, base: cfg.url }, fetchImpl);
  }

  get allowDelete() { return this.cfg.allowDelete; }

  async calendarByKey(key: string): Promise<Calendar> {
    const cals = await this.dav.listCalendars();
    const c = cals.find((x) => x.key === key);
    if (!c) throw new ToolError('NOT_FOUND', '그 eventId의 캘린더가 없어');
    return c;
  }

  async events(opts: { calendar?: string; start: string; end: string; limit: number }): Promise<{ events: EventRow[]; truncated: boolean }> {
    const startMs = toUtcMs(opts.start, this.tz);
    const endMs = toUtcMs(opts.end, this.tz, { endOfDay: true });
    if (endMs <= startMs) throw new ToolError('BAD_INPUT', '끝이 시작보다 빨라');
    if (endMs - startMs > 400 * 86400000) throw new ToolError('BAD_INPUT', '한 번에 400일까지만 볼 수 있어');
    const cals = opts.calendar ? [await this.dav.findCalendar(opts.calendar)] : (await this.dav.listCalendars()).filter((c) => !c.components.length || c.components.includes('VEVENT'));
    const rows: (EventRow & { _s: number })[] = [];
    for (const cal of cals) {
      const resources = await this.dav.fetchResources(cal, { startMs, endMs });
      for (const r of resources) {
        let ex;
        try { ex = expandResource(r.ics, { windowStartMs: startMs, windowEndMs: endMs }); } catch { continue; }
        for (const inst of ex.instances) {
          const v = viewOf(inst, ex.master, this.tz);
          const { startMs: s, endMs: _e, ...rest } = v;
          void _e;
          rows.push({
            calendar: cal.name,
            calendarKey: cal.key,
            eventId: `${cal.key}/${fileOf(r.href)}`,
            occurrence: inst.occKey,
            recurring: ex.recurring,
            ...rest,
            description: clip(rest.description, 300),
            _s: s,
          });
        }
      }
    }
    rows.sort((a, b) => a._s - b._s);
    const truncated = rows.length > opts.limit;
    return { events: rows.slice(0, opts.limit).map(({ _s, ...r }) => { void _s; return r; }), truncated };
  }

  async get(eventId: string) {
    const { calKey, file } = splitEventId(eventId);
    const cal = await this.calendarByKey(calKey);
    const res = await this.dav.getResource(this.dav.resourceUrl(cal, file), cal);
    return { cal, res };
  }

  // 이 일정의 인스턴스 하나 (반복이면 date 날의 것, 없으면 지금 이후 첫 번째)
  async occurrence(eventId: string, date?: string) {
    const { cal, res } = await this.get(eventId);
    const now = Date.now();
    const from = date ? toUtcMs(date, this.tz) : now - 86400000;
    const to = date ? toUtcMs(date, this.tz, { endOfDay: true }) : now + 400 * 86400000;
    const ex = expandResource(res.ics, { windowStartMs: from, windowEndMs: to });
    const views = ex.instances.map((i) => viewOf(i, ex.master, this.tz)).sort((a, b) => a.startMs - b.startMs);
    const pick = date ? views[0] : views.find((v) => v.endMs >= now) || views[0];
    if (!pick) throw new ToolError('NOT_FOUND', date ? '그날에는 이 일정이 없어' : '앞으로 남은 이 일정이 없어');
    return { cal, view: pick, recurring: ex.recurring };
  }
}

export function registerCalendarTools(server: McpServer, svc: CalendarService, tz: string) {
  server.registerTool('calendar_list', {
    title: '네이버 캘린더 목록',
    description: '네이버 캘린더 목록을 돌려준다. readOnly가 true인 캘린더(구독 캘린더 등)에는 일정을 넣거나 고칠 수 없다.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async () => run(async () => {
    const cals = await svc.dav.listCalendars({ fresh: true });
    return ok({
      calendars: cals.map((c) => ({
        key: c.key,
        name: c.name,
        color: c.color,
        components: c.components,
        readOnly: c.writable === false,
      })),
    });
  }));

  server.registerTool('calendar_events', {
    title: '기간별 일정',
    description: `기간 안의 일정을 날짜순으로 돌려준다. 반복 일정(음력 기념일 포함)은 날짜별로 펼친다. 날짜는 YYYY-MM-DD, 시각은 YYYY-MM-DDTHH:mm(${tz} 기준) 또는 시간대 포함 ISO 형식. 종일 일정의 end는 마지막 날(포함)이다.`,
    inputSchema: {
      start: z.string().optional().describe('시작 날짜 또는 시각 (기본: 오늘)'),
      end: z.string().optional().describe('끝 날짜(포함) 또는 시각 (기본: 시작 + 6일)'),
      calendar: z.string().optional().describe('캘린더 이름이나 key (비우면 전체)'),
      limit: z.number().int().min(1).max(1000).optional().describe('최대 개수 (기본 200)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (a) => run(async () => {
    const start = a.start ?? todayIn(tz);
    const end = a.end ?? formatInTz(toUtcMs(start, tz) + 6 * 86400000, tz).slice(0, 10);
    const r = await svc.events({ calendar: a.calendar, start, end, limit: a.limit ?? 200 });
    return ok({ range: { start, end }, count: r.events.length, truncated: r.truncated, events: r.events });
  }));

  server.registerTool('calendar_get_event', {
    title: '일정 하나',
    description: '일정 하나의 전체 내용과 etag를 돌려준다. 고치거나 지우기 전에 읽어 두면 그사이 바뀐 일정을 덮지 않는다.',
    inputSchema: { eventId: z.string().describe('calendar_events가 준 eventId') },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (a) => run(async () => {
    const { cal, res } = await svc.get(a.eventId);
    const now = Date.now();
    const ex = expandResource(res.ics, { windowStartMs: now - 86400000, windowEndMs: now + 400 * 86400000 });
    const all = expandResource(res.ics, { windowStartMs: -8.64e15, windowEndMs: now + 400 * 86400000, maxIterations: 2000 });
    const firstInst = all.instances[0];
    const base = firstInst ? viewOf(firstInst, all.master, tz) : null;
    const upcoming = ex.instances.map((i) => viewOf(i, ex.master, tz)).filter((v) => v.endMs >= now).sort((x, y) => x.startMs - y.startMs).slice(0, 5);
    const strip = (v: EventView) => { const { startMs, endMs, ...r } = v; void startMs; void endMs; return r; };
    return ok({
      eventId: a.eventId,
      calendar: cal.name,
      etag: res.etag,
      recurring: all.recurring,
      rule: ruleText(all.master),
      exceptions: Math.max(0, (res.ics.match(/^RECURRENCE-ID/gim) || []).length),
      first: base ? strip(base) : null,
      upcoming: upcoming.map(strip),
    });
  }));

  server.registerTool('calendar_create_event', {
    title: '일정 만들기',
    description: `네이버 캘린더에 일정을 만든다. 시각은 YYYY-MM-DDTHH:mm(${tz} 기준). 종일 일정은 allDay=true에 YYYY-MM-DD, end는 마지막 날(포함). end를 비우면 1시간(종일은 하루).`,
    inputSchema: {
      calendar: z.string().describe('캘린더 이름이나 key'),
      title: z.string().min(1),
      start: z.string(),
      end: z.string().optional(),
      allDay: z.boolean().optional(),
      location: z.string().optional(),
      description: z.string().optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async (a) => run(async () => {
    const cal = await svc.dav.findCalendar(a.calendar);
    if (cal.writable === false) throw new ToolError('READ_ONLY', '읽기 전용 캘린더라 일정을 넣을 수 없어');
    if (cal.components.length && !cal.components.includes('VEVENT')) throw new ToolError('UNSUPPORTED', '이 캘린더는 일정을 받지 않아');
    const { uid, ics } = buildNewIcs({ title: a.title, start: a.start, end: a.end, allDay: a.allDay, location: a.location, description: a.description }, tz);
    // 네이버는 PUT한 주소가 아니라 「UID.ics」 자리에 일정을 둔다(2026-12-18 실측) → 처음부터 그 이름으로 만든다
    const file = `${uid}.ics`;
    const r = await svc.dav.create(svc.dav.resourceUrl(cal, file), ics);
    return ok({ created: true, eventId: `${cal.key}/${file}`, calendar: cal.name, etag: r.etag });
  }));

  server.registerTool('calendar_update_event', {
    title: '일정 고치기',
    description: '일정의 제목 · 시각 · 장소 · 메모를 고친다. 준 항목만 바뀐다(빈 문자열은 지움). etag를 주면 그 뒤로 바뀐 일정은 고치지 않는다. 반복 일정은 날짜 · 시각을 바꾸지 않는다.',
    inputSchema: {
      eventId: z.string(),
      etag: z.string().optional().describe('calendar_get_event가 준 etag'),
      title: z.string().optional(),
      start: z.string().optional(),
      end: z.string().optional(),
      allDay: z.boolean().optional(),
      location: z.string().optional(),
      description: z.string().optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  }, async (a) => run(async () => {
    const { cal, res } = await svc.get(a.eventId);
    if (cal.writable === false) throw new ToolError('READ_ONLY', '읽기 전용 캘린더라 고칠 수 없어');
    if (!res.etag) throw new ToolError('NO_ETAG', '서버가 etag를 주지 않아 안전하게 고칠 수 없어');
    if (a.etag && a.etag !== res.etag) throw new ToolError('CONFLICT', '그사이 일정이 바뀌었어. calendar_get_event로 다시 읽은 뒤 고쳐 줘');
    const next = applyUpdate(res.ics, { title: a.title, start: a.start, end: a.end, allDay: a.allDay, location: a.location, description: a.description }, tz);
    const r = await svc.dav.update(res.url, next, res.etag);
    return ok({ updated: true, eventId: a.eventId, etag: r.etag });
  }));

  if (svc.allowDelete) {
    server.registerTool('calendar_delete_event', {
      title: '일정 지우기',
      description: '일정을 지운다(되돌릴 수 없음). 반복 일정이면 모든 날짜가 지워진다. etag를 주면 그 뒤로 바뀐 일정은 지우지 않는다.',
      inputSchema: { eventId: z.string(), etag: z.string().optional() },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    }, async (a) => run(async () => {
      const { cal, res } = await svc.get(a.eventId);
      if (cal.writable === false) throw new ToolError('READ_ONLY', '읽기 전용 캘린더라 지울 수 없어');
      if (!res.etag) throw new ToolError('NO_ETAG', '서버가 etag를 주지 않아 안전하게 지울 수 없어');
      if (a.etag && a.etag !== res.etag) throw new ToolError('CONFLICT', '그사이 일정이 바뀌었어. 다시 확인한 뒤 지워 줘');
      await svc.dav.remove(res.url, res.etag);
      return ok({ deleted: true, eventId: a.eventId });
    }));
  }
}
