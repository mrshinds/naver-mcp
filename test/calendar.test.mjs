import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startCalDAV } from './fakes/caldav.mjs';
import { calendars } from './fixtures.mjs';
import { connect, USER, PASS } from './helpers.mjs';

let dav;
beforeEach(async () => { dav = await startCalDAV({ user: USER, password: PASS, calendars: calendars() }); });
afterEach(async () => { await dav.close(); });

const env = (extra = {}) => ({ NAVER_ID: USER, NAVER_APP_PASSWORD: PASS, NAVER_MCP_MAIL: 'off', NAVER_MCP_CALDAV_URL: dav.url, ...extra });
const personal = () => dav.state.calendars.find((c) => c.key === 'cal-personal');

test('달력 목록 · 읽기 전용 표시', async () => {
  const s = await connect(env());
  try {
    const r = await s.call('calendar_list');
    assert.equal(r.isError, false, r.text);
    const by = Object.fromEntries(r.data.calendars.map((c) => [c.key, c]));
    assert.equal(by['cal-personal'].readOnly, false);
    assert.equal(by['cal-sub'].readOnly, true);
    assert.deepEqual(by['cal-todo'].components, ['VTODO']);
  } finally { await s.close(); }
});

test('기간별 일정 · 주소만 주는 응답을 multiget으로 다시 받음 · 시각 표시', async () => {
  const s = await connect(env());
  try {
    const r = await s.call('calendar_events', { start: '2026-12-20', end: '2026-12-25', calendar: '개인' });
    assert.equal(r.isError, false, r.text);
    const titles = r.data.events.map((e) => e.title);
    assert.deepEqual(titles, ['가상 회의', '장소 없는 일정', '모르는 장소', '가상 약속', '가상 휴가']);
    const meeting = r.data.events[0];
    assert.equal(meeting.start, '2026-12-20T10:00:00+09:00');
    assert.equal(meeting.end, '2026-12-20T11:00:00+09:00');
    assert.equal(meeting.eventId, 'cal-personal/single.ics');
    assert.equal(r.data.events.find((e) => e.title === '가상 약속').description, '첫 줄\n둘째 줄\n\n셋째 & 줄', '구글식 <br> 메모는 줄바꿈으로');
    const vac = r.data.events.find((e) => e.title === '가상 휴가');
    assert.equal(vac.allDay, true);
    assert.equal(vac.start, '2026-12-24');
    assert.equal(vac.end, '2026-12-25', '종일 일정 end는 마지막 날(포함)');
    assert.ok(dav.state.log.some((l) => l.method === 'REPORT'), 'REPORT 사용');
  } finally { await s.close(); }
});

test('음력 예외 펼침 — 옮긴 날짜에만 나오고 원래 날짜에는 없음', async () => {
  const s = await connect(env());
  try {
    const y26 = await s.call('calendar_events', { start: '2026-01-01', end: '2026-12-31', calendar: 'cal-personal' });
    const l26 = y26.data.events.filter((e) => e.title === '가상 음력 기념일');
    assert.deepEqual(l26.map((e) => e.start), ['2026-02-17']);
    const y27 = await s.call('calendar_events', { start: '2027-01-01', end: '2027-12-31', calendar: 'cal-personal' });
    const l27 = y27.data.events.filter((e) => e.title === '가상 음력 기념일');
    assert.deepEqual(l27.map((e) => e.start), ['2027-02-06']);
    const y28 = await s.call('calendar_events', { start: '2028-01-01', end: '2028-12-31', calendar: 'cal-personal' });
    const l28 = y28.data.events.filter((e) => e.title === '가상 음력 기념일');
    assert.deepEqual(l28.map((e) => e.start), ['2028-01-29'], '예외 없는 해는 규칙대로');
    assert.ok(l26.every((e) => e.recurring));
  } finally { await s.close(); }
});

test('일정 하나 · etag · 반복 규칙', async () => {
  const s = await connect(env());
  try {
    const r = await s.call('calendar_get_event', { eventId: 'cal-personal/lunar.ics' });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.data.recurring, true);
    assert.match(r.data.rule, /FREQ=YEARLY/);
    assert.equal(r.data.exceptions, 2);
    assert.ok(r.data.etag);
    const bad = await s.call('calendar_get_event', { eventId: 'cal-personal/none.ics' });
    assert.equal(bad.isError, true);
    assert.match(bad.text, /NOT_FOUND/);
  } finally { await s.close(); }
});

test('만들기 — If-None-Match · 한글 제목 · 읽기 전용 캘린더 거절', async () => {
  const s = await connect(env());
  try {
    const r = await s.call('calendar_create_event', { calendar: '개인', title: '새 가상 일정, 쉼표; 포함', start: '2026-12-28T15:30', location: '가상시 테스트로 1' });
    assert.equal(r.isError, false, r.text);
    const put = dav.state.log.find((l) => l.method === 'PUT');
    assert.equal(put.ifNoneMatch, '*');
    // 네이버처럼 UID.ics 자리에 저장돼도, 돌려준 eventId로 바로 읽고 고칠 수 있어야 함
    const got = await s.call('calendar_get_event', { eventId: r.data.eventId });
    assert.equal(got.isError, false, got.text);
    assert.ok(got.data.etag, 'GET에 ETag가 없어도 etag를 받음');
    const upd = await s.call('calendar_update_event', { eventId: r.data.eventId, etag: got.data.etag, location: '가상시 예시길 22' });
    assert.equal(upd.isError, false, upd.text);
    const ev = await s.call('calendar_events', { start: '2026-12-28', end: '2026-12-28', calendar: '개인' });
    assert.equal(ev.data.events.length, 1);
    assert.equal(ev.data.events[0].title, '새 가상 일정, 쉼표; 포함');
    assert.equal(ev.data.events[0].start, '2026-12-28T15:30:00+09:00');
    assert.equal(ev.data.events[0].end, '2026-12-28T16:30:00+09:00');
    const allDay = await s.call('calendar_create_event', { calendar: '개인', title: '가상 종일', start: '2026-12-29', end: '2026-12-30', allDay: true });
    assert.equal(allDay.isError, false, allDay.text);
    const ad = await s.call('calendar_events', { start: '2026-12-29', end: '2026-12-30', calendar: '개인' });
    const a = ad.data.events.find((e) => e.title === '가상 종일');
    assert.equal(a.start, '2026-12-29');
    assert.equal(a.end, '2026-12-30');
    const ro = await s.call('calendar_create_event', { calendar: '구독 캘린더', title: 'x', start: '2026-12-28T10:00' });
    assert.equal(ro.isError, true);
    assert.match(ro.text, /READ_ONLY/);
  } finally { await s.close(); }
});

test('고치기 — If-Match로 그사이 바뀐 일정을 덮지 않음', async () => {
  const s = await connect(env());
  try {
    // 다른 기기가 읽은 직후 고친 상황
    dav.state.afterGet.set('single.ics', (it) => { it.ics = it.ics.replace('SUMMARY:가상 회의', 'SUMMARY:다른 기기에서 고친 제목'); });
    const r = await s.call('calendar_update_event', { eventId: 'cal-personal/single.ics', title: '덮어쓰면 안 되는 제목' });
    assert.equal(r.isError, true, '그사이 바뀌었으면 실패해야 함');
    assert.match(r.text, /CONFLICT/);
    assert.match(personal().items.get('single.ics').ics, /다른 기기에서 고친 제목/);
    const put = dav.state.log.filter((l) => l.method === 'PUT').pop();
    assert.ok(put.ifMatch, 'If-Match를 보냄');
  } finally { await s.close(); }
});

test('고치기 — 오래된 etag 거절 · 정상 고치기 · 반복 일정 시각 변경 거절', async () => {
  const s = await connect(env());
  try {
    const g = await s.call('calendar_get_event', { eventId: 'cal-personal/single.ics' });
    const stale = await s.call('calendar_update_event', { eventId: 'cal-personal/single.ics', etag: '"old"', title: 'x' });
    assert.match(stale.text, /CONFLICT/);
    const r = await s.call('calendar_update_event', { eventId: 'cal-personal/single.ics', etag: g.data.etag, title: '고친 가상 회의', start: '2026-12-20T13:00' });
    assert.equal(r.isError, false, r.text);
    const ev = await s.call('calendar_events', { start: '2026-12-20', end: '2026-12-20', calendar: '개인' });
    assert.equal(ev.data.events[0].title, '고친 가상 회의');
    assert.equal(ev.data.events[0].start, '2026-12-20T13:00:00+09:00');
    assert.equal(ev.data.events[0].end, '2026-12-20T14:00:00+09:00', '길이는 그대로');
    assert.equal(ev.data.events[0].location, '가상시 테스트로 1', '안 준 항목은 그대로');
    const rec = await s.call('calendar_update_event', { eventId: 'cal-personal/lunar.ics', start: '2026-03-01', allDay: true });
    assert.match(rec.text, /UNSUPPORTED/);
  } finally { await s.close(); }
});

test('지우기는 기본값 꺼짐 · 켜면 If-Match로 지움', async () => {
  let s = await connect(env());
  try {
    assert.ok(!(await s.tools()).includes('calendar_delete_event'));
    const r = await s.call('calendar_delete_event', { eventId: 'cal-personal/noloc.ics' });
    assert.equal(r.isError, true);
    assert.ok(personal().items.has('noloc.ics'));
  } finally { await s.close(); }
  s = await connect(env({ NAVER_MCP_ALLOW_DELETE: 'true' }));
  try {
    const t = (await s.client.listTools()).tools.find((x) => x.name === 'calendar_delete_event');
    assert.equal(t.annotations.destructiveHint, true);
    const r = await s.call('calendar_delete_event', { eventId: 'cal-personal/noloc.ics' });
    assert.equal(r.isError, false, r.text);
    assert.ok(!personal().items.has('noloc.ics'));
    const del = dav.state.log.find((l) => l.method === 'DELETE');
    assert.ok(del.ifMatch);
  } finally { await s.close(); }
});

test('로그인 실패 — 비밀번호가 오류문 · 로그에 없음', async () => {
  const s = await connect(env({ NAVER_APP_PASSWORD: 'wrong-secret-value' }));
  try {
    const r = await s.call('calendar_list');
    assert.match(r.text, /NAVER_AUTH/);
    assert.ok(!r.text.includes('wrong-secret-value'));
    assert.ok(!s.stderr().includes('wrong-secret-value'));
  } finally { await s.close(); }
});

const make = async (s, args) => s.call('calendar_create_event', { calendar: '개인', title: '반복 시험', ...args });
const starts = async (s, start, end) => (await s.call('calendar_events', { start, end, calendar: '개인' })).data.events.filter((e) => e.title === '반복 시험').map((e) => e.start.slice(0, 16));

test('반복 일정 — 매일 · 매주 · 매월 · 매년과 끝 조건', async () => {
  const s = await connect(env());
  try {
    const cases = [
      [{ start: '2028-03-01T09:00', repeat: { freq: 'daily', interval: 2, count: 3 } }, ['2028-03-01', '2028-04-30'], ['2028-03-01T09:00', '2028-03-03T09:00', '2028-03-05T09:00']],
      // 아침 8시는 UTC로 전날이라 요일이 밀리기 쉬운 시각
      [{ start: '2028-05-01T08:00', repeat: { freq: 'weekly', days: ['MO', 'WE'], until: '2028-05-10' } }, ['2028-05-01', '2028-06-30'], ['2028-05-01T08:00', '2028-05-03T08:00', '2028-05-08T08:00', '2028-05-10T08:00']],
      [{ start: '2028-07-03T08:00:00+09:00', repeat: { freq: 'weekly', days: ['MO'], count: 2 } }, ['2028-07-01', '2028-08-31'], ['2028-07-03T08:00', '2028-07-10T08:00']],
      [{ start: '2028-09-30T10:00', repeat: { freq: 'monthly', until: '2028-11-30' } }, ['2028-09-01', '2028-12-31'], ['2028-09-30T10:00', '2028-10-30T10:00', '2028-11-30T10:00']],
      [{ start: '2029-02-10', allDay: true, repeat: { freq: 'yearly', until: '2030-02-10' } }, ['2029-02-01', '2030-02-28'], ['2029-02-10', '2030-02-10']],
    ];
    for (const [args, range, want] of cases) {
      const r = await make(s, args);
      assert.equal(r.isError, false, r.text);
      assert.equal(r.data.verified, true, r.text);
      assert.deepEqual(await starts(s, ...range), want, JSON.stringify(args.repeat));
    }
  } finally { await s.close(); }
});

test('반복 일정 — 끝이 없으면 밝히고, 맞지 않는 조건은 거절', async () => {
  const s = await connect(env());
  try {
    const r = await make(s, { start: '2028-01-31T10:00', repeat: { freq: 'monthly' } });
    assert.match(r.data.note, /끝나는 날 없이 반복하는 일정이에요\. 31일이 없는 달/);
    const bad = [
      [{ freq: 'weekly', days: ['TU'] }, /시작 날짜의 요일/],
      [{ freq: 'daily', days: ['MO'] }, /매주 반복에만/],
      [{ freq: 'daily', until: '2028-02-01', count: 3 }, /하나만/],
      [{ freq: 'daily', until: '2027-12-31' }, /시작 날짜보다 빨라요/],
      [{ freq: 'daily', until: '2028-02-01T10:00' }, /YYYY-MM-DD/],
    ];
    const n = personal().items.size;
    for (const [repeat, msg] of bad) assert.match((await make(s, { start: '2028-01-31T10:00', repeat })).text, msg);
    assert.equal(personal().items.size, n, '거절한 일정은 만들지 않음');
  } finally { await s.close(); }
});

test('알림 — 넣고 읽고 바꾸고 없애기', async () => {
  const s = await connect(env());
  try {
    const r = await make(s, { start: '2028-02-01T10:00', reminders: [60, 10, 10] });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.data.verified, true);
    const get = async () => (await s.call('calendar_get_event', { eventId: r.data.eventId })).data.reminders;
    assert.deepEqual(await get(), [10, 60]);
    const kept = await s.call('calendar_update_event', { eventId: r.data.eventId, location: '가상시 테스트로 1' });
    assert.equal(kept.isError, false, kept.text);
    assert.deepEqual(await get(), [10, 60], '안 넣으면 그대로');
    await s.call('calendar_update_event', { eventId: r.data.eventId, reminders: [1440] });
    assert.deepEqual(await get(), [1440]);
    await s.call('calendar_update_event', { eventId: r.data.eventId, reminders: [] });
    assert.deepEqual(await get(), []);
    assert.match((await make(s, { start: '2028-02-02T10:00', reminders: [-10] })).text, /종일 일정에만/);
    const day = await make(s, { start: '2028-02-03', allDay: true, reminders: [360, -540] });
    assert.deepEqual((await s.call('calendar_get_event', { eventId: day.data.eventId })).data.reminders, [-540, 360]);
  } finally { await s.close(); }
});

test('저장한 뒤 달라진 반복과 알림을 알려 줌', async () => {
  dav.state.onPut = (ics) => ics.replace(/^RRULE:.*\r\n/m, '').replace(/BEGIN:VALARM[\s\S]*?END:VALARM\r\n/g, '');
  const s = await connect(env());
  try {
    const r = await make(s, { start: '2028-02-01T10:00', repeat: { freq: 'daily', count: 3 }, reminders: [10] });
    assert.equal(r.data.verified, false);
    assert.match(r.data.warning, /반복과 알림 설정이 달라졌어요/);
  } finally { await s.close(); }
});
