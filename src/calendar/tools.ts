import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Config } from '../config.js';
import { NaverCalDAV, type Calendar } from './caldav.js';
import { expandResource, viewOf, buildNewIcs, applyUpdate, toUtcMs, todayIn, ruleText, remindersOf, storedDiffers, formatInTz, REPEAT_FREQ, WEEKDAYS, type EventView } from './ics.js';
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
  if (i <= 0 || i === eventId.length - 1) throw new ToolError('BAD_INPUT', 'eventId 꼴이 맞지 않아요. calendar_events가 돌려준 eventId를 그대로 넣어 주세요.');
  return { calKey: eventId.slice(0, i), file: eventId.slice(i + 1) };
}

const remindersSchema = z.array(z.number().int().min(-1439).max(40320)).max(5)
  .describe('알림 목록. 시작 몇 분 전인지 분으로 써요 (예: [10, 60]). 종일 일정은 그날 0시가 기준이라 전날 오후 6시는 360, 그날 오전 9시는 -540이에요');

const repeatSchema = z.object({
  freq: z.enum(REPEAT_FREQ).describe('daily 매일, weekly 매주, monthly 매월, yearly 매년'),
  interval: z.number().int().min(1).max(99).optional().describe('몇 번에 한 번 (기본값 1. 2주마다면 weekly에 2)'),
  days: z.array(z.enum(WEEKDAYS)).max(7).optional().describe('매주 반복할 요일. 시작 날짜의 요일이 들어 있어야 해요 (비우면 시작 날짜의 요일)'),
  until: z.string().optional().describe('반복이 끝나는 날 YYYY-MM-DD (그날 포함)'),
  count: z.number().int().min(2).max(999).optional().describe('모두 몇 번 (until과 함께 쓰지 않아요)'),
}).describe('반복. until과 count를 모두 비우면 끝나는 날 없이 반복해요');

export class CalendarService {
  dav: NaverCalDAV;
  constructor(private cfg: NonNullable<Config['calendar']>, private tz: string, fetchImpl?: typeof fetch) {
    this.dav = new NaverCalDAV({ user: cfg.user, password: cfg.password, base: cfg.url }, fetchImpl);
  }

  get allowDelete() { return this.cfg.allowDelete; }

  async calendarByKey(key: string): Promise<Calendar> {
    const cals = await this.dav.listCalendars();
    const c = cals.find((x) => x.key === key);
    if (!c) throw new ToolError('NOT_FOUND', '그 eventId의 캘린더가 없어요');
    return c;
  }

  async events(opts: { calendar?: string; start: string; end: string; limit: number }): Promise<{ events: EventRow[]; truncated: boolean }> {
    const startMs = toUtcMs(opts.start, this.tz);
    const endMs = toUtcMs(opts.end, this.tz, { endOfDay: true });
    if (endMs <= startMs) throw new ToolError('BAD_INPUT', '끝나는 시각이 시작 시각보다 빨라요');
    if (endMs - startMs > 400 * 86400000) throw new ToolError('BAD_INPUT', '한 번에 400일까지만 볼 수 있어요');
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

  // 저장된 일정을 다시 읽어, 보낸 반복과 알림이 그대로 남았는지 본다
  async verify(eventId: string, sent: string) {
    try {
      const { res } = await this.get(eventId);
      const d = storedDiffers(sent, res.ics);
      const lost = [d.repeat ? '반복' : '', d.reminders ? '알림' : ''].filter(Boolean);
      return lost.length
        ? { verified: false, warning: `네이버가 저장하면서 ${lost.join('과 ')} 설정이 달라졌어요. 네이버 캘린더에서 확인해 주세요.` }
        : { verified: true };
    } catch {
      return { verified: false, warning: '저장한 뒤 다시 읽지 못했어요. 반복과 알림이 맞는지 네이버 캘린더에서 확인해 주세요.' };
    }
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
    if (!pick) throw new ToolError('NOT_FOUND', date ? '그날에는 이 일정이 없어요' : '앞으로 남은 이 일정이 없어요');
    return { cal, view: pick, recurring: ex.recurring };
  }
}

export function registerCalendarTools(server: McpServer, svc: CalendarService, tz: string) {
  server.registerTool('calendar_list', {
    title: '캘린더 보기',
    description: '네이버 캘린더 목록을 알려 줘요. readOnly가 true인 캘린더(구독 캘린더 등)에는 일정을 만들거나 수정할 수 없어요.',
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
    title: '일정 보기',
    description: `정한 기간에 든 일정을 날짜순으로 알려 줘요. 반복 일정(음력 기념일 포함)은 날짜마다 펼쳐 보여 줘요. 날짜는 YYYY-MM-DD, 시각은 YYYY-MM-DDTHH:mm(${tz} 기준)이나 시간대가 붙은 ISO 꼴로 써요. 종일 일정의 end는 마지막 날이에요(그날 포함).`,
    inputSchema: {
      start: z.string().optional().describe('시작 날짜나 시각 (기본값 오늘)'),
      end: z.string().optional().describe('끝 날짜(그날 포함)나 시각 (기본값 시작일부터 6일 뒤)'),
      calendar: z.string().optional().describe('캘린더 이름이나 key (비우면 모든 캘린더)'),
      limit: z.number().int().min(1).max(1000).optional().describe('최대 개수 (기본값 200)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (a) => run(async () => {
    const start = a.start ?? todayIn(tz);
    const end = a.end ?? formatInTz(toUtcMs(start, tz) + 6 * 86400000, tz).slice(0, 10);
    const r = await svc.events({ calendar: a.calendar, start, end, limit: a.limit ?? 200 });
    return ok({ range: { start, end }, count: r.events.length, truncated: r.truncated, events: r.events });
  }));

  server.registerTool('calendar_get_event', {
    title: '일정 자세히 보기',
    description: '일정 하나의 모든 내용과 etag를 알려 줘요. 수정하거나 삭제하기 전에 읽어 두면 그사이 바뀐 일정을 덮어쓰지 않아요.',
    inputSchema: { eventId: z.string().describe('calendar_events가 돌려준 eventId') },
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
      reminders: remindersOf(all.master ?? firstInst?.data ?? null),
      exceptions: Math.max(0, (res.ics.match(/^RECURRENCE-ID/gim) || []).length),
      first: base ? strip(base) : null,
      upcoming: upcoming.map(strip),
    });
  }));

  server.registerTool('calendar_create_event', {
    title: '일정 만들기',
    description: `네이버 캘린더에 일정을 만들어요. 시각은 YYYY-MM-DDTHH:mm(${tz} 기준)으로 써요. 종일 일정은 allDay=true에 YYYY-MM-DD로 쓰고, end는 마지막 날(그날 포함)이에요. end를 비우면 1시간(종일 일정은 하루)으로 만들어요. 반복과 알림도 넣을 수 있어요.`,
    inputSchema: {
      calendar: z.string().describe('캘린더 이름이나 key'),
      title: z.string().min(1),
      start: z.string(),
      end: z.string().optional(),
      allDay: z.boolean().optional(),
      location: z.string().optional(),
      description: z.string().optional(),
      repeat: repeatSchema.optional(),
      reminders: remindersSchema.optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async (a) => run(async () => {
    const cal = await svc.dav.findCalendar(a.calendar);
    if (cal.writable === false) throw new ToolError('READ_ONLY', '읽기 전용 캘린더라 일정을 만들 수 없어요');
    if (cal.components.length && !cal.components.includes('VEVENT')) throw new ToolError('UNSUPPORTED', '이 캘린더에는 일정을 만들 수 없어요');
    const { uid, ics } = buildNewIcs({ title: a.title, start: a.start, end: a.end, allDay: a.allDay, location: a.location, description: a.description, repeat: a.repeat, reminders: a.reminders }, tz);
    // 네이버는 PUT한 주소가 아니라 「UID.ics」 자리에 일정을 둔다(2026-12-18 실측) → 처음부터 그 이름으로 만든다
    const file = `${uid}.ics`;
    const r = await svc.dav.create(svc.dav.resourceUrl(cal, file), ics);
    const eventId = `${cal.key}/${file}`;
    const checked = a.repeat || a.reminders?.length ? await svc.verify(eventId, ics) : {};
    const endless = a.repeat && !a.repeat.until && !a.repeat.count;
    const day = Number(a.start.slice(8, 10));
    const note = [
      endless ? '끝나는 날 없이 반복하는 일정이에요.' : '',
      a.repeat?.freq === 'monthly' && day > 28 ? `${day}일이 없는 달에는 일정이 생기지 않아요.` : '',
      a.repeat?.freq === 'yearly' && a.start.slice(5, 10) === '02-29' ? '2월 29일이 없는 해에는 일정이 생기지 않아요.' : '',
    ].filter(Boolean).join(' ');
    return ok({ created: true, eventId, calendar: cal.name, etag: r.etag, ...checked, ...(note ? { note } : {}) });
  }));

  server.registerTool('calendar_update_event', {
    title: '일정 수정하기',
    description: '일정의 제목, 시각, 장소, 메모, 알림을 수정해요. 넣은 항목만 바뀌고, 빈 문자열을 넣으면 그 항목을 비워요. etag를 넣으면 그 뒤로 바뀐 일정은 수정하지 않아요. 알림은 넣은 목록으로 모두 바뀌고, 빈 목록을 넣으면 없어져요. 반복 일정은 날짜와 시각, 반복 규칙을 바꾸지 않아요.',
    inputSchema: {
      eventId: z.string(),
      etag: z.string().optional().describe('calendar_get_event가 돌려준 etag'),
      title: z.string().optional(),
      start: z.string().optional(),
      end: z.string().optional(),
      allDay: z.boolean().optional(),
      location: z.string().optional(),
      description: z.string().optional(),
      reminders: remindersSchema.optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  }, async (a) => run(async () => {
    const { cal, res } = await svc.get(a.eventId);
    if (cal.writable === false) throw new ToolError('READ_ONLY', '읽기 전용 캘린더라 수정할 수 없어요');
    if (!res.etag) throw new ToolError('NO_ETAG', '서버가 etag를 주지 않아 안전하게 수정할 수 없어요');
    if (a.etag && a.etag !== res.etag) throw new ToolError('CONFLICT', '그사이 일정이 바뀌었어요. calendar_get_event로 다시 읽은 뒤 수정해 주세요.');
    const next = applyUpdate(res.ics, { title: a.title, start: a.start, end: a.end, allDay: a.allDay, location: a.location, description: a.description, reminders: a.reminders }, tz);
    const r = await svc.dav.update(res.url, next, res.etag);
    const checked = a.reminders ? await svc.verify(a.eventId, next) : {};
    return ok({ updated: true, eventId: a.eventId, etag: r.etag, ...checked });
  }));

  if (svc.allowDelete) {
    server.registerTool('calendar_delete_event', {
      title: '일정 삭제하기',
      description: '일정을 삭제해요. 삭제한 일정은 되돌릴 수 없어요. 반복 일정이면 모든 날짜가 삭제돼요. etag를 넣으면 그 뒤로 바뀐 일정은 삭제하지 않아요.',
      inputSchema: { eventId: z.string(), etag: z.string().optional() },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    }, async (a) => run(async () => {
      const { cal, res } = await svc.get(a.eventId);
      if (cal.writable === false) throw new ToolError('READ_ONLY', '읽기 전용 캘린더라 삭제할 수 없어요');
      if (!res.etag) throw new ToolError('NO_ETAG', '서버가 etag를 주지 않아 안전하게 삭제할 수 없어요');
      if (a.etag && a.etag !== res.etag) throw new ToolError('CONFLICT', '그사이 일정이 바뀌었어요. 다시 확인한 뒤 삭제해 주세요.');
      await svc.dav.remove(res.url, res.etag);
      return ok({ deleted: true, eventId: a.eventId });
    }));
  }
}
