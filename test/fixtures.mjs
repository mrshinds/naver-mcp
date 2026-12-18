// 지어낸 일정 (시험 전용)
import { ics } from './helpers.mjs';

const TZ = [
  'BEGIN:VTIMEZONE', 'TZID:Asia/Seoul', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0900', 'TZOFFSETTO:+0900', 'TZNAME:KST', 'END:STANDARD', 'END:VTIMEZONE',
];

export const CAL_ITEMS = {
  'single.ics': ics([...TZ, 'BEGIN:VEVENT', 'UID:single-1', 'DTSTAMP:20261201T000000Z', 'DTSTART;TZID=Asia/Seoul:20261220T100000', 'DTEND;TZID=Asia/Seoul:20261220T110000', 'SUMMARY:가상 회의', 'LOCATION:가상시 테스트로 1', 'DESCRIPTION:지어낸 메모', 'END:VEVENT']),
  // 음력 기념일: 매년 반복 + 해마다 양력 날짜를 옮긴 예외
  'lunar.ics': ics([
    'BEGIN:VEVENT', 'UID:lunar-1', 'DTSTAMP:20250101T000000Z', 'DTSTART;VALUE=DATE:20250129', 'DTEND;VALUE=DATE:20250130', 'RRULE:FREQ=YEARLY', 'SUMMARY:가상 음력 기념일', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:lunar-1', 'DTSTAMP:20250101T000000Z', 'RECURRENCE-ID;VALUE=DATE:20260129', 'DTSTART;VALUE=DATE:20260217', 'DTEND;VALUE=DATE:20260218', 'SUMMARY:가상 음력 기념일', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:lunar-1', 'DTSTAMP:20250101T000000Z', 'RECURRENCE-ID;VALUE=DATE:20270129', 'DTSTART;VALUE=DATE:20270206', 'DTEND;VALUE=DATE:20270207', 'SUMMARY:가상 음력 기념일', 'END:VEVENT',
  ]),
  'allday.ics': ics(['BEGIN:VEVENT', 'UID:allday-1', 'DTSTAMP:20261201T000000Z', 'DTSTART;VALUE=DATE:20261224', 'DTEND;VALUE=DATE:20261226', 'SUMMARY:가상 휴가', 'LOCATION:가상시 테스트로 1', 'END:VEVENT']),
  'noloc.ics': ics([...TZ, 'BEGIN:VEVENT', 'UID:noloc-1', 'DTSTAMP:20261201T000000Z', 'DTSTART;TZID=Asia/Seoul:20261221T140000', 'DTEND;TZID=Asia/Seoul:20261221T150000', 'SUMMARY:장소 없는 일정', 'END:VEVENT']),
  'unknown.ics': ics([...TZ, 'BEGIN:VEVENT', 'UID:unknown-1', 'DTSTAMP:20261201T000000Z', 'DTSTART;TZID=Asia/Seoul:20261222T140000', 'DTEND;TZID=Asia/Seoul:20261222T150000', 'SUMMARY:모르는 장소', 'LOCATION:어디인지 모를 곳', 'END:VEVENT']),
  'cafe.ics': ics([...TZ, 'BEGIN:VEVENT', 'UID:cafe-1', 'DTSTAMP:20261201T000000Z', 'DTSTART;TZID=Asia/Seoul:20261223T190000', 'DTEND;TZID=Asia/Seoul:20261223T200000', 'SUMMARY:가상 약속', 'LOCATION:모의 카페 본점', 'DESCRIPTION:첫 줄<br>둘째 줄<br><br>셋째 &amp; 줄', 'END:VEVENT']),
};

export const calendars = () => [
  { key: 'cal-personal', name: '개인', items: { ...CAL_ITEMS } },
  { key: 'cal-sub', name: '구독 캘린더', writable: false, items: { 'sub.ics': ics(['BEGIN:VEVENT', 'UID:sub-1', 'DTSTAMP:20261201T000000Z', 'DTSTART;VALUE=DATE:20261231', 'DTEND;VALUE=DATE:20270101', 'SUMMARY:구독 일정', 'END:VEVENT']) } },
  { key: 'cal-todo', name: '할 일', components: ['VTODO'], items: {} },
];
