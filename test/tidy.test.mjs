// 메일함 정리: 보낸 곳별 세기 · 조건으로 옮기기 · 편지함 만들기와 삭제 (가짜 네이버 메일 서버)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startImap } from './fakes/imap.mjs';
import { USER, PASS, connect } from './helpers.mjs';
import { MovePlans } from '../dist/mail/tidy.js';

const mail = (from, subject, day = '2026-12-01') => ({ raw: Buffer.from([`From: ${from}`, 'To: tester@example.com', `Subject: ${subject}`, `Date: ${new Date(day + 'T03:00:00Z').toUTCString()}`, '', 'x', ''].join('\r\n')) });
const NEWS = '"Daily News" <news@example.com>';

async function open(mailboxes, { imap = {}, env = {} } = {}) {
  const box = await startImap({ user: USER, password: PASS, mailboxes, ...imap });
  const s = await connect({
    NAVER_ID: USER, NAVER_APP_PASSWORD: PASS, NAVER_MCP_CALENDAR: 'off', NAVER_MCP_ALLOW_ORGANIZE: 'true',
    NAVER_MCP_IMAP_HOST: '127.0.0.1', NAVER_MCP_IMAP_PORT: String(box.port), NAVER_MCP_IMAP_SECURE: 'false', ...env,
  });
  return {
    box, s,
    names: () => box.boxes.map((b) => b.name),
    subjects: (n) => box.boxes.find((b) => b.name === n).messages.map((m) => m.search.subject),
    close: async () => { await s.close(); await box.close(); },
  };
}
const basic = () => [
  { name: 'INBOX', messages: [mail(NEWS, 'news 1'), mail(NEWS, '[test] news 2', '2026-12-02'), mail('News Team <NEWS@example.com>', 'news 3', '2026-12-03'), mail('boss@corp.example', 'meeting', '2026-12-04')] },
  { name: '소식', messages: [] },
  { name: 'Deleted Messages', specialUse: '\\Trash', messages: [] },
  { name: 'Drafts', specialUse: '\\Drafts', messages: [] },
  { name: '내게쓴메일함', messages: [] },
];

test('보낸 곳별 세기 — 많은 순서 · 주소 대소문자는 같은 곳 · 이름은 최근 것 · 정리를 꺼도 쓸 수 있음', async () => {
  const t = await open(basic(), { env: { NAVER_MCP_ALLOW_ORGANIZE: 'false' } });
  try {
    const r = await t.s.call('mail_count_senders');
    assert.equal(r.data.total, 4, r.text);
    assert.deepEqual(r.data.senders.map((x) => [x.sender, x.count, x.unread, x.latest]), [['News Team <news@example.com>', 3, 3, '2026-12-03'], ['boss@corp.example', 1, 1, '2026-12-04']]);
    const d = await t.s.call('mail_count_senders', { byDomain: true, limit: 1 });
    assert.deepEqual(d.data.senders.map((x) => [x.sender, x.count]), [['example.com', 3]]);
    assert.deepEqual(d.data.others, { senders: 1, count: 1 });
    assert.equal((await t.s.call('mail_count_senders', { since: '2026-12-03' })).data.total, 2);
    assert.match((await t.s.call('mail_count_senders', { folder: '없음' })).text, /NOT_FOUND/);
  } finally { await t.close(); }
});

test('조건으로 옮기기 — 미리 보기는 옮기지 않고, 확인한 메일만 옮기고, 되돌릴 수 있음', async () => {
  const t = await open(basic());
  try {
    const p = await t.s.call('mail_move_preview', { from: 'news@example.com', excludeSubject: '[TEST]', to: '소식' });
    assert.equal(p.data.count, 2, p.text);
    assert.equal(p.data.excluded, 1);
    assert.deepEqual(p.data.period, { from: '2026-12-01', to: '2026-12-03' });
    assert.equal(t.subjects('INBOX').length, 4, '아직 옮기지 않음');
    assert.ok(!t.box.log.includes('MOVE'));
    // 미리 보기 뒤에 온 메일은 조건에 맞아도 옮기지 않는다
    t.box.boxes[0].messages.push({ ...t.box.boxes[0].messages[0], uid: t.box.boxes[0].uidNext++, search: { subject: 'news 4', from: 'news@example.com', to: '', cc: '', body: '' }, flags: new Set() });
    const r = await t.s.call('mail_move', { planId: p.data.planId });
    assert.equal(r.data.moved, 2, r.text);
    assert.deepEqual(t.subjects('INBOX'), ['[test] news 2', 'meeting', 'news 4']);
    assert.deepEqual(t.subjects('소식').sort(), ['news 1', 'news 3']);
    assert.match((await t.s.call('mail_move', { planId: p.data.planId })).text, /NOT_FOUND/, '같은 목록을 두 번 옮기지 않음');
    const u = await t.s.call('mail_move', { planId: r.data.undoPlanId });
    assert.equal(u.data.moved, 2, u.text);
    assert.equal(t.subjects('INBOX').length, 5);
    assert.deepEqual(t.subjects('소식'), []);
  } finally { await t.close(); }
});

test('조건으로 옮기기 — 그사이 사라진 메일은 건너뛰고, 조건이 없거나 잘못된 곳이면 거절', async () => {
  const t = await open(basic());
  try {
    const p = await t.s.call('mail_move_preview', { from: 'news', to: 'Deleted Messages' });
    assert.match(p.data.note, /시간이 지나면/);
    t.box.boxes[0].messages.shift();
    const r = await t.s.call('mail_move', { planId: p.data.planId });
    assert.deepEqual([r.data.moved, r.data.notFound], [2, 1], r.text);
    const bad = [[{ to: '소식' }, /조건을 하나는/], [{ from: 'x', to: '없음' }, /mail_create_folder/], [{ from: 'x', to: 'Drafts' }, /UNSUPPORTED/], [{ from: 'x', to: 'INBOX' }, /BAD_INPUT/]];
    for (const [args, re] of bad) assert.match((await t.s.call('mail_move_preview', args)).text, re);
    const none = await t.s.call('mail_move_preview', { from: 'nobody', to: '소식' });
    assert.deepEqual([none.data.count, none.data.planId], [0, undefined]);
    for (const args of [{}, { uids: [1] }, { to: '소식' }, { planId: 'abc', to: '소식' }]) assert.match((await t.s.call('mail_move', args)).text, /BAD_INPUT/);
    assert.match((await t.s.call('mail_move', { planId: 'abc' })).text, /NOT_FOUND/);
  } finally { await t.close(); }
});

test('조건으로 옮기기 — 1000통에서 250통을 나눠 옮기고, 보이지 않던 메일이 있을 수 있다고 알림', async () => {
  const t = await open([{ name: 'INBOX', messages: Array.from({ length: 1000 }, (_, i) => mail(i % 4 ? 'other@example.com' : NEWS, `m${i}`)) }, { name: '소식', messages: [] }]);
  try {
    const c = await t.s.call('mail_count_senders');
    assert.deepEqual(c.data.senders.map((x) => x.count), [750, 250]);
    assert.match(c.data.note, /1000통만/);
    const p = await t.s.call('mail_move_preview', { from: 'news@example.com', to: '소식' });
    assert.equal(p.data.count, 250);
    assert.ok(p.text.length < 2000, '많이 옮겨도 답이 길지 않음');
    const r = await t.s.call('mail_move', { planId: p.data.planId });
    assert.equal(r.data.moved, 250, r.text);
    assert.equal(t.box.log.filter((x) => x === 'MOVE').length, 3);
    assert.match(r.data.note, /더 오래된 메일이 새로 보여요/);
    assert.equal((await t.s.call('mail_move', { planId: r.data.undoPlanId })).data.moved, 250);
  } finally { await t.close(); }
});

test('편지함 — 만들고, 이름을 바꾸고, 비어 있으면 삭제', async () => {
  const t = await open(basic());
  try {
    assert.equal((await t.s.call('mail_create_folder', { name: ' 데일리 & 소식 ' })).data.path, '데일리 & 소식');
    assert.ok(t.names().includes('데일리 & 소식'));
    assert.match((await t.s.call('mail_create_folder', { name: '데일리 & 소식' })).text, /이미 있어요/);
    for (const name of ['', '  ', 'a/b', 'a*b', 'inbox']) assert.equal((await t.s.call('mail_create_folder', { name })).isError, true, name);
    const one = await t.s.call('mail_move', { uids: [1], to: '데일리 & 소식' });
    assert.deepEqual(one.data.messages[0].from, ['Daily News <news@example.com>']);
    const r = await t.s.call('mail_rename_folder', { folder: '데일리 & 소식', name: '브리핑' });
    assert.deepEqual([r.data.path, r.data.messages], ['브리핑', 1], r.text);
    assert.match((await t.s.call('mail_rename_folder', { folder: '브리핑', name: '소식' })).text, /이미 있어요/);
    const full = await t.s.call('mail_delete_folder', { folder: '브리핑' });
    assert.match(full.text, /NOT_EMPTY.*1통/);
    assert.deepEqual(t.subjects('브리핑'), ['news 1'], '메일이 든 편지함은 그대로');
    await t.s.call('mail_move', { folder: '브리핑', uids: [1], to: 'INBOX' });
    assert.equal((await t.s.call('mail_delete_folder', { folder: '브리핑' })).data.deleted, true);
    assert.ok(!t.names().includes('브리핑'));
  } finally { await t.close(); }
});

test('편지함 — 기본 편지함과 하위 편지함이 있는 편지함은 바꾸거나 삭제하지 않음', async () => {
  const t = await open([...basic(), { name: '업무', messages: [] }, { name: '업무/보고', messages: [] }]);
  const before = t.names();
  try {
    for (const folder of ['INBOX', 'Drafts', 'Deleted Messages', '내게쓴메일함', '업무', '없음']) {
      assert.equal((await t.s.call('mail_delete_folder', { folder })).isError, true, folder);
      assert.equal((await t.s.call('mail_rename_folder', { folder, name: '새 이름' })).isError, true, folder);
    }
    assert.deepEqual(t.names(), before);
    assert.equal((await t.s.call('mail_rename_folder', { folder: '업무/보고', name: '결과' })).data.path, '업무/결과');
  } finally { await t.close(); }
});

test('편지함 — 네이버가 거절하면 그대로 알려 주고, 허용을 끄면 도구가 없음', async () => {
  const t = await open(basic(), { imap: { denyFolders: true } });
  const off = await open(basic(), { env: { NAVER_MCP_ALLOW_ORGANIZE: 'false' } });
  try {
    assert.match((await t.s.call('mail_create_folder', { name: '새 편지함' })).text, /만들지 못했어요.*not permitted/);
    assert.match((await t.s.call('mail_delete_folder', { folder: '소식' })).text, /삭제하지 못했어요/);
    for (const n of ['mail_create_folder', 'mail_rename_folder', 'mail_delete_folder', 'mail_move_preview']) assert.equal((await off.s.call(n, { name: 'x', folder: '소식', from: 'x', to: '소식' })).isError, true);
    assert.ok(off.names().includes('소식'));
  } finally { await t.close(); await off.close(); }
});

test('미리 보기 기록은 시간이 지나면 잊음', async () => {
  const plans = new MovePlans(20);
  const p = plans.add({ folder: 'INBOX', to: '소식', uids: [1], uidValidity: '1' });
  assert.equal(plans.get(p.id).uids[0], 1);
  await new Promise((r) => setTimeout(r, 40));
  assert.throws(() => plans.get(p.id), /다시 해 주세요/);
});
