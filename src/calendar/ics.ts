// 일정 묶음(.ics) 펼치기 · 만들기 · 고치기
// 펼치기는 n2g lib/expand.js에서 옮겼다. 실측으로 확인한 네이버 구조:
//   · 음력 기념일 = 매년 반복(RRULE) + 해마다 양력 날짜를 옮긴 예외(RECURRENCE-ID) 묶음
//   · 반복 없이 예외만 들어 있는 묶음도 있음
//   · 시각은 TZID=Asia/Seoul, 종일은 VALUE=DATE (끝 날짜는 다음 날)
/* eslint-disable @typescript-eslint/no-explicit-any */

import ICAL from 'ical.js';
import { createHash, randomUUID } from 'node:crypto';
import { ToolError } from '../util.js';

const I: any = ICAL;
const KST_MS = 9 * 3600 * 1000;
const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');
const pad = (n: number) => String(n).padStart(2, '0');

const SEOUL_VTIMEZONE = [
  'BEGIN:VCALENDAR', 'BEGIN:VTIMEZONE', 'TZID:Asia/Seoul', 'BEGIN:STANDARD', 'DTSTART:19700101T000000',
  'TZOFFSETFROM:+0900', 'TZOFFSETTO:+0900', 'TZNAME:KST', 'END:STANDARD', 'END:VTIMEZONE', 'END:VCALENDAR',
].join('\r\n');

let seoulReady = false;
function ensureSeoul() {
  if (seoulReady) return;
  if (!I.TimezoneService.has('Asia/Seoul')) {
    const vtz = new I.Component(I.parse(SEOUL_VTIMEZONE)).getFirstSubcomponent('vtimezone');
    I.TimezoneService.register(new I.Timezone(vtz));
  }
  seoulReady = true;
}

function registerZones(comp: any) {
  for (const vtz of comp.getAllSubcomponents('vtimezone')) {
    const tzid = vtz.getFirstPropertyValue('tzid');
    if (tzid && !I.TimezoneService.has(tzid)) {
      try { I.TimezoneService.register(new I.Timezone(vtz)); } catch { /* 형식이 이상한 시간대는 서울로 간주 */ }
    }
  }
}

function tzidOf(t: any): string {
  if (t.zone === I.Timezone.utcTimezone) return 'UTC';
  const id = t.zone && t.zone.tzid && t.zone.tzid !== 'floating' ? t.zone.tzid : (t.timezone || null);
  if (!id || id === 'floating') return 'floating';
  if (id === 'UTC' || id === 'Z') return 'UTC';
  return id;
}

const isIana = (id: string) => /^[A-Za-z]+(?:\/[A-Za-z0-9_+\-]+)+$/.test(id);
const isSeoul = (id: string) => id === 'Asia/Seoul' || !isIana(id);

// 실제 시각(epoch ms). 종일은 서울 자정, 시간대 없는 시각은 서울로 본다.
export function epochMs(t: any): number {
  if (t.isDate) return Date.UTC(t.year, t.month - 1, t.day) - KST_MS;
  const id = tzidOf(t);
  const wall = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);
  if (id === 'UTC') return wall;
  if (id !== 'floating' && !isSeoul(id) && I.TimezoneService.has(id)) return t.toUnixTime() * 1000;
  return wall - KST_MS;
}

const wallKey = (t: any) => (t.isDate
  ? `${t.year}${pad(t.month)}${pad(t.day)}`
  : `${t.year}${pad(t.month)}${pad(t.day)}T${pad(t.hour)}${pad(t.minute)}${pad(t.second)}`);

function baseDuration(master: any) {
  const ev = new I.Event(master);
  const isDate = ev.startDate && ev.startDate.isDate;
  let d: any = null;
  if (master.hasProperty('dtend') || master.hasProperty('duration')) d = ev.duration;
  if (!d || d.toSeconds() < 0) d = I.Duration.fromString(isDate ? 'P1D' : 'PT0S');
  return d;
}

function instanceEnd(comp: any, start: any, fallbackDur: any) {
  const dtend = comp.getFirstPropertyValue('dtend');
  if (dtend) return dtend;
  const end = start.clone();
  end.addDuration(comp.getFirstPropertyValue('duration') || fallbackDur);
  return end;
}

export interface Instance { occKey: string; data: any; start: any; end: any }
export interface Expanded { uid: string; master: any; instances: Instance[]; orphans: number; cancelled: number; recurring: boolean }

export function parseIcs(ics: string): any {
  ensureSeoul();
  try {
    const comp = new I.Component(I.parse(ics));
    registerZones(comp);
    return comp;
  } catch {
    throw new ToolError('BAD_ICS', '일정 데이터를 읽지 못했어요. 형식에 오류가 있어요.');
  }
}

// 묶음 하나 → 기간에 걸치는 인스턴스 목록
export function expandResource(ics: string, { windowStartMs, windowEndMs, maxIterations = 20000 }: { windowStartMs: number; windowEndMs: number; maxIterations?: number }): Expanded {
  const comp = parseIcs(ics);
  const vevents = comp.getAllSubcomponents('vevent');
  const result: Expanded = { uid: '', master: null, instances: [], orphans: 0, cancelled: 0, recurring: false };
  if (!vevents.length) return result;

  const master = vevents.find((v: any) => !v.hasProperty('recurrence-id')) || null;
  const exceptions = vevents.filter((v: any) => v.hasProperty('recurrence-id'));
  result.master = master;
  result.uid = (master || vevents[0]).getFirstPropertyValue('uid') || sha1(ics).slice(0, 16);
  result.recurring = !!master && (master.hasProperty('rrule') || master.hasProperty('rdate'));

  const byWall = new Map<string, any>();
  const byEpoch = new Map<number, any>();
  for (const ex of exceptions) {
    const rid = ex.getFirstPropertyValue('recurrence-id');
    byWall.set(wallKey(rid), ex);
    byEpoch.set(epochMs(rid), ex);
  }
  const used = new Set<any>();

  const push = (occKey: string, data: any, start: any, end: any) => {
    if (String(data.getFirstPropertyValue('status') || '').toUpperCase() === 'CANCELLED') { result.cancelled++; return; }
    const s = epochMs(start);
    const e = Math.max(epochMs(end), s);
    const overlaps = s < windowEndMs && (e > windowStartMs || (e === s && s >= windowStartMs));
    if (overlaps) result.instances.push({ occKey, data, start, end });
  };

  if (master && master.getFirstPropertyValue('dtstart')) {
    const event = new I.Event(master);
    const dur = baseDuration(master);
    if (result.recurring) {
      const it = event.iterator();
      let next: any;
      let n = 0;
      while ((next = it.next())) {
        if (++n > maxIterations) break;
        const sMs = epochMs(next);
        if (sMs >= windowEndMs) break;
        const k = wallKey(next);
        const ex = byWall.get(k) || byEpoch.get(sMs);
        if (ex) {
          used.add(ex);
          const st = ex.getFirstPropertyValue('dtstart') || next;
          push(k, ex, st, instanceEnd(ex, st, dur));
        } else {
          const end = next.clone();
          end.addDuration(dur);
          push(k, master, next, end);
        }
      }
    } else {
      const st0 = event.startDate;
      const ex = byWall.get(wallKey(st0)) || byEpoch.get(epochMs(st0));
      if (ex) {
        used.add(ex);
        const st = ex.getFirstPropertyValue('dtstart') || st0;
        push('single', ex, st, instanceEnd(ex, st, dur));
      } else {
        push('single', master, st0, instanceEnd(master, st0, dur));
      }
    }
  }

  // 짝을 못 찾은 예외 = 그 자체로 하나의 일정 (예외만 든 묶음, 기간 밖 반복에서 옮겨 온 날짜 등)
  for (const ex of exceptions) {
    if (used.has(ex)) continue;
    result.orphans++;
    const st = ex.getFirstPropertyValue('dtstart');
    if (!st) continue;
    const dur = master ? baseDuration(master) : I.Duration.fromString(st.isDate ? 'P1D' : 'PT0S');
    push(wallKey(ex.getFirstPropertyValue('recurrence-id')), ex, st, instanceEnd(ex, st, dur));
  }
  return result;
}

// ── 시각 표시 ────────────────────────────────────────────

function tzOffsetMin(ms: number, tz: string): number {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

export function formatInTz(ms: number, tz: string): string {
  const off = tzOffsetMin(ms, tz);
  const d = new Date(ms + off * 60000);
  const sign = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

const isoDate = (t: any) => `${t.year}-${pad(t.month)}-${pad(t.day)}`;
const addDays = (iso: string, n: number) => {
  const [y, m, d] = iso.split('-').map(Number);
  const x = new Date(Date.UTC(y, m - 1, d + n));
  return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}`;
};

const htmlToText = (s: string) => (/<(br|p|div|\/p|\/div|b|\/b|a\s)[^>]*>/i.test(s)
  ? s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\n{3,}/g, '\n\n').trim()
  : s);

export interface EventView {
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  startMs: number;
  endMs: number;
  location: string;
  description: string;
  status: string | null;
}

export function viewOf(inst: Instance, master: any, tz: string): EventView {
  const own = inst.data;
  const pick = (name: string) => {
    const v = own.getFirstPropertyValue(name);
    if (v !== null && v !== undefined && v !== '') return v;
    return own !== master && master ? master.getFirstPropertyValue(name) : v;
  };
  const text = (name: string) => {
    const v = pick(name);
    return v === null || v === undefined ? '' : String(v).trim();
  };
  const startMs = epochMs(inst.start);
  const endMs = Math.max(epochMs(inst.end), startMs);
  const allDay = !!inst.start.isDate;
  let start: string;
  let end: string;
  if (allDay) {
    start = isoDate(inst.start);
    const endEx = inst.end.isDate ? isoDate(inst.end) : addDays(start, 1);
    end = endEx > start ? addDays(endEx, -1) : start; // 마지막 날(포함)
  } else {
    start = formatInTz(startMs, tz);
    end = formatInTz(endMs, tz);
  }
  return {
    title: text('summary') || '(제목 없음)',
    start,
    end,
    allDay,
    startMs,
    endMs,
    location: text('location'),
    // 구글 캘린더에서 넘어온 메모는 <br> 같은 HTML이 섞여 있어 줄바꿈 글자로 바꾼다
    description: htmlToText(text('description')),
    status: text('status') || null,
  };
}

// ── 만들기 · 고치기 ──────────────────────────────────────

export interface EventFields {
  title?: string;
  start?: string;
  end?: string;
  allDay?: boolean;
  location?: string;
  description?: string;
  repeat?: Repeat;
  reminders?: number[];
}

export const REPEAT_FREQ = ['daily', 'weekly', 'monthly', 'yearly'] as const;
export const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;
export interface Repeat {
  freq: typeof REPEAT_FREQ[number];
  interval?: number;
  days?: (typeof WEEKDAYS[number])[];
  until?: string;
  count?: number;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const ZONED_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;

// 시간대 tz의 벽시계 시각 → UTC ms
function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let ms = guess - tzOffsetMin(guess, tz) * 60000;
  ms = guess - tzOffsetMin(ms, tz) * 60000;
  return ms;
}

function makeTime(input: string, allDay: boolean, tz: string): any {
  ensureSeoul();
  let m = input.match(DATE_RE);
  if (allDay) {
    if (!m) m = input.slice(0, 10).match(DATE_RE);
    if (!m) throw new ToolError('BAD_INPUT', '종일 일정의 날짜는 YYYY-MM-DD 꼴로 넣어 주세요');
    return I.Time.fromData({ year: +m[1], month: +m[2], day: +m[3], isDate: true });
  }
  if (m) throw new ToolError('BAD_INPUT', '시각이 없는 날짜예요. 종일 일정이면 allDay를 true로 넣어 주세요');
  const z = input.match(ZONED_RE);
  if (z) {
    const t = I.Time.fromJSDate(new Date(input), true);
    return t;
  }
  const l = input.match(LOCAL_RE);
  if (!l) throw new ToolError('BAD_INPUT', '시각은 YYYY-MM-DDTHH:mm 꼴로 넣어 주세요');
  const [y, mo, d, h, mi, s] = [+l[1], +l[2], +l[3], +l[4], +l[5], +(l[6] || 0)];
  if (tz === 'Asia/Seoul') {
    return I.Time.fromData({ year: y, month: mo, day: d, hour: h, minute: mi, second: s, isDate: false }, I.TimezoneService.get('Asia/Seoul'));
  }
  return I.Time.fromJSDate(new Date(zonedToUtc(y, mo, d, h, mi, s, tz)), true);
}

function setTimeProp(ev: any, name: string, t: any) {
  ev.removeAllProperties(name);
  const p = new I.Property(name);
  p.setValue(t);
  if (!t.isDate && t.zone && t.zone.tzid === 'Asia/Seoul') p.setParameter('tzid', 'Asia/Seoul');
  ev.addProperty(p);
}

function setText(ev: any, name: string, value: string | undefined) {
  if (value === undefined) return;
  ev.removeAllProperties(name);
  if (value !== '') ev.addPropertyWithValue(name, value);
}

function touch(ev: any) {
  const now = I.Time.fromJSDate(new Date(), true);
  ev.updatePropertyWithValue('dtstamp', now);
  ev.updatePropertyWithValue('last-modified', now);
}

// 반복 규칙(RRULE). 시작 시각이 규칙에 맞지 않으면 프로그램마다 다르게 펼치므로 미리 거절한다
function makeRule(r: Repeat, start: any, tz: string): any {
  if (r.until && r.count) throw new ToolError('BAD_INPUT', '반복이 끝나는 날(until)과 횟수(count)는 하나만 넣어 주세요');
  if (r.days?.length && r.freq !== 'weekly') throw new ToolError('BAD_INPUT', '요일(days)은 매주 반복에만 쓸 수 있어요');
  const data: any = { freq: r.freq.toUpperCase() };
  if (r.interval && r.interval > 1) data.interval = r.interval;
  if (r.days?.length) {
    const startDay = WEEKDAYS[new Date(Date.UTC(start.year, start.month - 1, start.day)).getUTCDay()];
    if (!r.days.includes(startDay)) throw new ToolError('BAD_INPUT', '시작 날짜의 요일이 반복할 요일(days)에 들어 있어야 해요');
    data.byday = WEEKDAYS.filter((d) => r.days!.includes(d));
  }
  if (r.count) data.count = r.count;
  if (r.until) {
    if (!DATE_RE.test(r.until)) throw new ToolError('BAD_INPUT', '반복이 끝나는 날은 YYYY-MM-DD 꼴로 넣어 주세요');
    const day = makeTime(r.until, true, tz);
    // 시각이 있는 일정의 끝은 UTC로 적어야 한다(RFC 5545). 그날의 일정까지 들어가게 그날 마지막 초로 한다
    data.until = start.isDate ? day : I.Time.fromJSDate(new Date(toUtcMs(r.until, tz, { endOfDay: true }) - 1000), true);
    if (epochMs(data.until) < epochMs(start)) throw new ToolError('BAD_INPUT', '반복이 끝나는 날이 시작 날짜보다 빨라요');
  }
  return I.Recur.fromData(data);
}

// 알림: 시작 몇 분 전인지의 목록. 종일 일정은 그날 0시가 기준이라 음수면 그날 0시 뒤다
function setReminders(ev: any, minutes: number[] | undefined, allDay: boolean) {
  if (minutes === undefined) return;
  if (!allDay && minutes.some((m) => m < 0)) throw new ToolError('BAD_INPUT', '시작한 뒤에 울리는 알림(음수)은 종일 일정에만 넣을 수 있어요');
  ev.removeAllSubcomponents('valarm');
  for (const m of [...new Set(minutes)].sort((a, b) => a - b)) {
    const al = new I.Component('valarm');
    al.addPropertyWithValue('action', 'DISPLAY');
    al.addPropertyWithValue('description', String(ev.getFirstPropertyValue('summary') || '알림'));
    al.addPropertyWithValue('trigger', I.Duration.fromSeconds(-m * 60));
    ev.addSubcomponent(al);
  }
}

// 일정에 든 알림을 「시작 몇 분 전」으로 읽는다. 시각이 정해진 알림이나 끝 기준 알림도 시작 기준으로 바꾼다
export function remindersOf(ev: any): number[] {
  if (!ev) return [];
  const out = new Set<number>();
  const start = ev.getFirstPropertyValue('dtstart');
  for (const al of ev.getAllSubcomponents('valarm')) {
    const p = al.getFirstProperty('trigger');
    const v = p?.getFirstValue();
    if (!v) continue;
    if (typeof v.toSeconds === 'function') {
      const fromEnd = String(p.getParameter('related') || '').toUpperCase() === 'END' ? baseDuration(ev).toSeconds() : 0;
      out.add(Math.round(-(v.toSeconds() + fromEnd) / 60) || 0);
    } else if (start) {
      out.add(Math.round((epochMs(start) - epochMs(v)) / 60000) || 0);
    }
  }
  return [...out].sort((a, b) => a - b);
}

// 만든 일정과 서버가 저장한 일정에서 반복과 알림이 달라졌는지 본다
export function storedDiffers(sent: string, stored: string): { repeat: boolean; reminders: boolean } {
  const m = (ics: string) => {
    const evs = parseIcs(ics).getAllSubcomponents('vevent');
    return evs.find((v: any) => !v.hasProperty('recurrence-id')) || evs[0];
  };
  const [a, b] = [m(sent), m(stored)];
  // 규칙은 같은 뜻이라도 다르게 적을 수 있어 글자가 아니라 펼친 날짜로 견준다
  const days = (ics: string, ev: any) => {
    const from = ev ? epochMs(ev.getFirstPropertyValue('dtstart')) : 0;
    return expandResource(ics, { windowStartMs: from, windowEndMs: from + 6 * 366 * 86400000, maxIterations: 1200 }).instances.map((i) => epochMs(i.start)).join();
  };
  const endless = (ev: any) => { const r = ev?.getFirstPropertyValue('rrule'); return !!r && !r.until && !r.count; };
  return {
    repeat: days(sent, a) !== days(stored, b) || endless(a) !== endless(b),
    reminders: remindersOf(a).join() !== remindersOf(b).join(),
  };
}

export function buildNewIcs(f: Required<Pick<EventFields, 'title' | 'start'>> & EventFields, tz: string): { uid: string; ics: string } {
  ensureSeoul();
  const allDay = !!f.allDay;
  // 반복은 벽시계 시각으로 되풀이돼야 한다. UTC로 적으면 요일이 하루 밀릴 수 있어 서울 시각으로 바꿔 둔다
  if (f.repeat && !allDay && tz !== 'Asia/Seoul') throw new ToolError('UNSUPPORTED', '반복 일정은 시간대가 Asia/Seoul일 때만 만들 수 있어요');
  const time = (s: string) => {
    const t = makeTime(s, allDay, tz);
    return f.repeat && !allDay && t.zone?.tzid !== 'Asia/Seoul' ? makeTime(formatInTz(epochMs(t), tz).slice(0, 19), false, tz) : t;
  };
  const start = time(f.start);
  let end: any;
  if (f.end) {
    end = time(f.end);
    if (allDay) end.adjust(1, 0, 0, 0); // 입력은 마지막 날(포함) → iCal 끝 날짜는 다음 날
  } else {
    end = start.clone();
    end.adjust(allDay ? 1 : 0, allDay ? 0 : 1, 0, 0);
  }
  if (epochMs(end) < epochMs(start)) throw new ToolError('BAD_INPUT', '끝나는 시각이 시작 시각보다 빨라요');

  const cal = new I.Component(['vcalendar', [], []]);
  cal.updatePropertyWithValue('prodid', '-//naver-mcp//KO');
  cal.updatePropertyWithValue('version', '2.0');
  cal.updatePropertyWithValue('calscale', 'GREGORIAN');
  if (!allDay && start.zone && start.zone.tzid === 'Asia/Seoul') {
    cal.addSubcomponent(new I.Component(I.parse(SEOUL_VTIMEZONE)).getFirstSubcomponent('vtimezone'));
  }
  const ev = new I.Component('vevent');
  const uid = `${randomUUID()}@naver-mcp`;
  ev.updatePropertyWithValue('uid', uid);
  touch(ev);
  setTimeProp(ev, 'dtstart', start);
  setTimeProp(ev, 'dtend', end);
  setText(ev, 'summary', f.title);
  setText(ev, 'location', f.location);
  setText(ev, 'description', f.description);
  if (f.repeat) ev.addPropertyWithValue('rrule', makeRule(f.repeat, start, tz));
  setReminders(ev, f.reminders, allDay);
  cal.addSubcomponent(ev);
  return { uid, ics: cal.toString() + '\r\n' };
}

export function applyUpdate(ics: string, f: EventFields, tz: string): string {
  const comp = parseIcs(ics);
  const vevents = comp.getAllSubcomponents('vevent');
  if (!vevents.length) throw new ToolError('BAD_ICS', '수정할 일정이 없어요');
  const master = vevents.find((v: any) => !v.hasProperty('recurrence-id')) || vevents[0];
  const recurring = master.hasProperty('rrule') || master.hasProperty('rdate') || vevents.length > 1;
  if ((f.start !== undefined || f.end !== undefined || f.allDay !== undefined) && recurring) {
    throw new ToolError('UNSUPPORTED', '반복 일정의 날짜와 시각은 여기서 바꿀 수 없어요. 예외 날짜가 꼬일 수 있어서예요. 제목과 장소, 메모, 알림만 수정할 수 있어요.');
  }
  const targets = recurring ? vevents : [master];
  for (const ev of targets) {
    setText(ev, 'summary', f.title);
    setText(ev, 'location', f.location);
    setText(ev, 'description', f.description);
  }
  if (!recurring && (f.start !== undefined || f.end !== undefined || f.allDay !== undefined)) {
    const cur = new I.Event(master);
    const allDay = f.allDay ?? !!cur.startDate.isDate;
    const start = f.start !== undefined ? makeTime(f.start, allDay, tz) : cur.startDate;
    let end: any;
    if (f.end !== undefined) {
      end = makeTime(f.end, allDay, tz);
      if (allDay) end.adjust(1, 0, 0, 0);
    } else {
      const dur = baseDuration(master);
      end = start.clone();
      end.addDuration(dur);
    }
    if (epochMs(end) < epochMs(start)) throw new ToolError('BAD_INPUT', '끝나는 시각이 시작 시각보다 빨라요');
    if (!start.isDate && start.zone && start.zone.tzid === 'Asia/Seoul' && !comp.getAllSubcomponents('vtimezone').some((v: any) => v.getFirstPropertyValue('tzid') === 'Asia/Seoul')) {
      comp.addSubcomponent(new I.Component(I.parse(SEOUL_VTIMEZONE)).getFirstSubcomponent('vtimezone'));
    }
    setTimeProp(master, 'dtstart', start);
    master.removeAllProperties('duration');
    setTimeProp(master, 'dtend', end);
  }
  for (const ev of targets) {
    setReminders(ev, f.reminders, !!ev.getFirstPropertyValue('dtstart')?.isDate);
    const seq = Number(ev.getFirstPropertyValue('sequence') || 0);
    ev.updatePropertyWithValue('sequence', seq + 1);
    touch(ev);
  }
  return comp.toString() + '\r\n';
}

// 기간 입력(YYYY-MM-DD 또는 시각) → UTC ms. 날짜만 주면 그날 0시(끝이면 다음 날 0시).
export function toUtcMs(input: string, tz: string, { endOfDay = false } = {}): number {
  const d = input.match(DATE_RE);
  if (d) {
    const ms = zonedToUtc(+d[1], +d[2], +d[3], 0, 0, 0, tz);
    return endOfDay ? ms + 86400000 : ms;
  }
  if (ZONED_RE.test(input)) {
    const ms = Date.parse(input);
    if (Number.isFinite(ms)) return ms;
  }
  const l = input.match(LOCAL_RE);
  if (l) return zonedToUtc(+l[1], +l[2], +l[3], +l[4], +l[5], +(l[6] || 0), tz);
  throw new ToolError('BAD_INPUT', '날짜는 YYYY-MM-DD, 시각은 YYYY-MM-DDTHH:mm 꼴로 넣어 주세요');
}

export function todayIn(tz: string): string {
  return formatInTz(Date.now(), tz).slice(0, 10);
}

export function ruleText(master: any): string | null {
  const r = master?.getFirstPropertyValue('rrule');
  return r ? String(r.toString()) : null;
}
