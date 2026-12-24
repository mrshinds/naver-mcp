// 열쇠가 있는 기능의 도구만 목록에 나온다 (연결 점검은 늘 나온다)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from './helpers.mjs';

const NAVER = { NAVER_ID: 'tester', NAVER_APP_PASSWORD: 'x' };
const MAPS = { NAVER_MAPS_CLIENT_ID: 'a', NAVER_MAPS_CLIENT_SECRET: 'b' };
// 0.4.0에서 뺀 장소 검색 열쇠. 남아 있어도 아무 도구도 켜지 않는다
const HUB = { NAVER_API_HUB_CLIENT_ID: 'c', NAVER_API_HUB_CLIENT_SECRET: 'd' };

const MAIL = ['mail_count_senders', 'mail_create_draft', 'mail_get_attachment', 'mail_list_folders', 'mail_read', 'mail_search', 'mail_thread'];
const CAL = ['calendar_create_event', 'calendar_events', 'calendar_get_event', 'calendar_list', 'calendar_update_event'];

async function toolsWith(env) {
  const s = await connect(env);
  try {
    const t = await s.tools();
    assert.ok(t.includes('naver_mcp_check'), '연결 점검은 늘 나옴');
    return t.filter((x) => x !== 'naver_mcp_check');
  } finally { await s.close(); }
}

test('열쇠가 없으면 연결 점검만 나옴', async () => {
  assert.deepEqual(await toolsWith({}), []);
});

test('아이디 + 비밀번호 하나만 있으면 안 켜짐', async () => {
  assert.deepEqual(await toolsWith({ NAVER_ID: 'tester' }), []);
  assert.deepEqual(await toolsWith({ NAVER_MAPS_CLIENT_ID: 'a' }), []);
});

test('네이버 아이디만 → 메일 · 달력 (보내기 · 지우기 없음)', async () => {
  assert.deepEqual(await toolsWith(NAVER), [...CAL, ...MAIL].sort());
});

test('메일 · 달력을 따로 끌 수 있음', async () => {
  assert.deepEqual(await toolsWith({ ...NAVER, NAVER_MCP_CALENDAR: 'off' }), MAIL);
  assert.deepEqual(await toolsWith({ ...NAVER, NAVER_MCP_MAIL: 'off' }), CAL);
});

test('지도 열쇠만 → 지도 도구', async () => {
  assert.deepEqual(await toolsWith(MAPS), ['map_compare_routes', 'map_driving_route', 'map_geocode', 'map_reverse_geocode', 'map_route_links', 'map_search_link', 'place_delete', 'place_list', 'place_save']);
});

test('예전 장소 검색 열쇠만 있으면 켜지는 도구가 없음', async () => {
  assert.deepEqual(await toolsWith(HUB), []);
});

test('달력 + 지도 → 묶음 기능', async () => {
  const t = await toolsWith({ ...NAVER, ...MAPS, NAVER_MCP_MAIL: 'off' });
  assert.ok(t.includes('plan_departure'));
  const t2 = await toolsWith({ ...NAVER, ...HUB, NAVER_MCP_MAIL: 'off' });
  assert.ok(!t2.includes('plan_departure'), '자동차 길(지도 열쇠) 없이 묶음 기능은 안 켜짐');
});

test('보내기 · 지우기는 켜야만 나옴', async () => {
  const t = await toolsWith({ ...NAVER, NAVER_MCP_ALLOW_SEND: 'true', NAVER_MCP_ALLOW_DELETE: 'true' });
  assert.ok(t.includes('mail_send'));
  assert.ok(t.includes('calendar_delete_event'));
  const t2 = await toolsWith({ ...NAVER, NAVER_MCP_ALLOW_SEND: 'yes please' });
  assert.ok(!t2.includes('mail_send'), '알 수 없는 값은 꺼짐');
});

test('메일 정리는 켜야만 나옴 · 옮기기는 확인이 필요한 도구로 표시', async () => {
  const off = await toolsWith(NAVER);
  const tidy = ['mail_move', 'mail_mark', 'mail_move_preview', 'mail_create_folder', 'mail_rename_folder', 'mail_delete_folder'];
  assert.deepEqual(off.filter((n) => tidy.includes(n)), []);
  const s = await connect({ ...NAVER, NAVER_MCP_ALLOW_ORGANIZE: 'true' });
  try {
    const list = (await s.client.listTools()).tools;
    assert.equal(list.find((t) => t.name === 'mail_move').annotations.destructiveHint, true);
    assert.equal(list.find((t) => t.name === 'mail_mark').annotations.readOnlyHint, false);
    assert.equal(list.find((t) => t.name === 'mail_delete_folder').annotations.destructiveHint, true);
    assert.deepEqual(list.map((t) => t.name).filter((n) => tidy.includes(n)).sort(), [...tidy].sort());
  } finally { await s.close(); }
  const s2 = await connect(NAVER);
  try { assert.equal((await s2.call('mail_move', { uids: [1], to: 'x' })).isError, true); } finally { await s2.close(); }
});

test('파일 선택 창은 윈도우와 macOS에서만 나오고, 끌 수 있음', async () => {
  const as = (platform, extra = {}) => connect({ ...NAVER, FAKE_PLATFORM: platform, ...extra }, { nodeArgs: ['--import', new URL('./fakes/as-platform.mjs', import.meta.url).href] });
  for (const [platform, extra, want] of [['win32', {}, true], ['darwin', {}, true], ['linux', {}, false], ['win32', { NAVER_MCP_FILE_PICKER: 'off' }, false]]) {
    const s = await as(platform, extra);
    try {
      const list = (await s.client.listTools()).tools;
      assert.equal(list.some((t) => t.name === 'mail_pick_files'), want, platform);
      assert.equal(!!list.find((t) => t.name === 'mail_create_draft').inputSchema.properties.pickId, want, platform);
    } finally { await s.close(); }
  }
});

test('읽기 도구는 readOnlyHint, 쓰기 도구는 아님', async () => {
  const s = await connect({ ...NAVER, ...MAPS, ...HUB });
  try {
    const list = (await s.client.listTools()).tools;
    const ro = list.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name);
    for (const n of ['mail_search', 'mail_read', 'calendar_events', 'map_geocode', 'plan_departure', 'place_list']) assert.ok(ro.includes(n), n);
    for (const n of ['mail_create_draft', 'calendar_create_event', 'calendar_update_event', 'place_save', 'place_delete']) assert.ok(!ro.includes(n), n);
  } finally { await s.close(); }
});
