import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { SMTPServer } from 'smtp-server';
import { startImap } from './fakes/imap.mjs';
import { connect, composed, legacyKorean, USER, PASS } from './helpers.mjs';

let imap;
let smtp;
let smtpPort;
const sent = [];

before(async () => {
  const a = await composed({ from: '가상 동료 <colleague@example.com>', to: 'tester@example.com', subject: '분기 회의 안내', text: '다음 주 화요일 10시에 회의가 있어요. 장소는 가상시 테스트로 1.', messageId: '<a1@example.com>', date: new Date('2026-12-10T01:00:00Z') });
  const c = await composed({ from: '가상 동료 <colleague@example.com>', to: 'tester@example.com', subject: 'Re: 분기 회의 안내', text: '확인 고마워요.', messageId: '<c1@example.com>', inReplyTo: '<b1@example.com>', references: '<a1@example.com> <b1@example.com>', date: new Date('2026-12-12T01:00:00Z') });
  const d = await composed({ from: '다른 사람 <other@example.com>', to: 'tester@example.com', subject: '분기 회의 안내', text: '제목만 같은 다른 메일', messageId: '<d1@example.com>', date: new Date('2026-12-13T01:00:00Z') });
  const att = await composed({ from: 'files@example.com', to: 'tester@example.com', subject: '첨부 시험', text: '파일 보냄', messageId: '<f1@example.com>', attachments: [{ filename: '가상 보고서.txt', content: '첨부 내용입니다' }] });
  // 분류 규칙으로 다른 편지함에 들어간 답장 (2026-12-19 실측 사례) · 스팸함의 답장
  const e = await composed({ from: '가상 동료 <colleague@example.com>', to: 'tester@example.com', subject: 'Re: 분기 회의 안내', text: '자료도 보낼게요.', messageId: '<e1@example.com>', inReplyTo: '<c1@example.com>', references: '<a1@example.com> <b1@example.com> <c1@example.com>', date: new Date('2026-12-14T01:00:00Z') });
  const j = await composed({ from: 'spam@example.com', to: 'tester@example.com', subject: 'Re: 분기 회의 안내', text: '스팸함 답장', messageId: '<j1@example.com>', inReplyTo: '<a1@example.com>', references: '<a1@example.com>', date: new Date('2026-12-15T01:00:00Z') });
  const b = await composed({ from: 'tester@example.com', to: 'colleague@example.com', subject: 'Re: 분기 회의 안내', text: '참석할게요.', messageId: '<b1@example.com>', inReplyTo: '<a1@example.com>', references: '<a1@example.com>', date: new Date('2026-12-11T01:00:00Z') });
  imap = await startImap({
    user: USER, password: PASS,
    mailboxes: [
      { name: 'INBOX', messages: [
        { raw: a, flags: ['\\Seen'] },
        { raw: legacyKorean({ subject: '옛 인코딩 한글 제목', body: '옛 인코딩 본문도 깨지지 않아야 해' }) },
        { raw: c },
        { raw: d },
        { raw: att },
      ] },
      { name: '보낸메일함', specialUse: '\\Sent', messages: [{ raw: b, flags: ['\\Seen'] }] },
      { name: '임시보관함', specialUse: '\\Drafts', messages: [] },
      { name: '거래처', messages: [{ raw: e, flags: ['\\Seen'] }] },
      { name: '스팸메일함', specialUse: '\\Junk', messages: [{ raw: j, flags: ['\\Seen'] }] },
    ],
  });
  smtp = new SMTPServer({
    secure: false, authOptional: false, allowInsecureAuth: true, disabledCommands: ['STARTTLS'], logger: false,
    onAuth(auth, _s, cb) { cb(auth.username === USER && auth.password === PASS ? null : new Error('bad'), { user: auth.username }); },
    onData(stream, session, cb) { const ch = []; stream.on('data', (x) => ch.push(x)); stream.on('end', () => { sent.push({ rcpt: session.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(ch).toString() }); cb(); }); },
  });
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  smtpPort = smtp.server.address().port;
});
after(async () => { await imap.close(); await new Promise((r) => smtp.close(r)); });

const env = (extra = {}) => ({
  NAVER_ID: USER, NAVER_APP_PASSWORD: PASS, NAVER_MCP_CALENDAR: 'off',
  NAVER_MCP_IMAP_HOST: '127.0.0.1', NAVER_MCP_IMAP_PORT: String(imap.port), NAVER_MCP_IMAP_SECURE: 'false',
  NAVER_MCP_SMTP_HOST: '127.0.0.1', NAVER_MCP_SMTP_PORT: String(smtpPort), NAVER_MCP_SMTP_SECURE: 'false',
  ...extra,
});

test('편지함 목록 · 한글 편지함 이름', async () => {
  const s = await connect(env());
  try {
    const r = await s.call('mail_list_folders');
    assert.equal(r.isError, false, r.text);
    const names = r.data.folders.map((f) => f.path);
    assert.deepEqual(names.sort(), ['INBOX', '보낸메일함', '임시보관함', '거래처', '스팸메일함'].sort());
    assert.equal(r.data.folders.find((f) => f.path === 'INBOX').unseen, 4);
  } finally { await s.close(); }
});

test('메일 찾기 · 한글 검색어 · 안 읽은 메일', async () => {
  const s = await connect(env());
  try {
    const r = await s.call('mail_search', { query: '분기 회의' });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.data.total, 3);
    assert.deepEqual(r.data.messages.map((m) => m.uid), [4, 3, 1]);
    const u = await s.call('mail_search', { unread: true, limit: 2 });
    assert.equal(u.data.total, 4);
    assert.equal(u.data.messages.length, 2);
    const old = await s.call('mail_search', { subject: '옛 인코딩' });
    assert.equal(old.data.messages[0].subject, '옛 인코딩 한글 제목');
  } finally { await s.close(); }
});

test('메일 읽기 · ks_c_5601-1987 한글이 깨지지 않음 · 읽음 표시 안 바뀜', async () => {
  const s = await connect(env());
  try {
    const r = await s.call('mail_read', { uid: 2 });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.data.subject, '옛 인코딩 한글 제목');
    assert.match(r.data.from[0], /^시험발신 <sender@example\.com>$/);
    assert.equal(r.data.text, '옛 인코딩 본문도 깨지지 않아야 해');
    const inbox = imap.boxes.find((b) => b.name === 'INBOX');
    assert.equal(inbox.messages[1].flags.has('\\Seen'), false);
  } finally { await s.close(); }
});

test('대화 묶음 · 보낸메일함 · 분류된 편지함 포함 · 제목만 같은 메일과 스팸함은 빠짐', async () => {
  const s = await connect(env());
  try {
    const r = await s.call('mail_thread', { uid: 3 });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.data.subject, '분기 회의 안내');
    assert.deepEqual(r.data.messages.map((m) => `${m.folder}:${m.uid}`), ['INBOX:1', '보낸메일함:1', 'INBOX:3', '거래처:1']);
    assert.equal(r.data.missingEarlier, 0);
    assert.equal(r.data.note, undefined);
    const cut = await s.call('mail_thread', { uid: 3, limit: 1 });
    assert.equal(cut.data.count, 1);
    assert.equal(cut.data.missingEarlier, 0, '개수 제한으로 잘린 메일은 못 찾은 메일이 아님');
    const withJunk = await s.call('mail_thread', { uid: 3, includeJunk: true });
    assert.deepEqual(withJunk.data.messages.map((m) => `${m.folder}:${m.uid}`), ['INBOX:1', '보낸메일함:1', 'INBOX:3', '거래처:1', '스팸메일함:1']);
  } finally { await s.close(); }
});

test('대화 묶음 · 보낸메일함에서 시작해도 받은 메일까지 묶음', async () => {
  const s = await connect(env());
  try {
    const r = await s.call('mail_thread', { folder: '보낸메일함', uid: 1 });
    assert.equal(r.isError, false, r.text);
    assert.deepEqual(r.data.messages.map((m) => `${m.folder}:${m.uid}`), ['INBOX:1', '보낸메일함:1', 'INBOX:3', '거래처:1']);
  } finally { await s.close(); }
});

test('대화 묶음 · 첫 메일이 IMAP에 안 보여도 같은 References를 가진 답장끼리 묶음', async () => {
  const mk = (id, extra, day) => composed({ from: 'a@example.com', to: 'tester@example.com', subject: 'Re: 오래된 논의', text: id, messageId: `<${id}@example.com>`, date: new Date(`2026-12-${day}T01:00:00Z`), ...extra });
  const old = '<gone@example.com>'; // 최근 1,000통 밖이라 서버가 주지 않는 메일
  const box = await startImap({ user: USER, password: PASS, mailboxes: [{ name: 'INBOX', messages: [
    { raw: await mk('r1', { inReplyTo: old, references: old }, '10') },
    { raw: await mk('r2', { inReplyTo: '<r1@example.com>', references: `${old} <r1@example.com>` }, '11') },
    { raw: await mk('r3', { inReplyTo: old }, '12') },
    { raw: await mk('x1', { inReplyTo: '<other@example.com>' }, '13') },
  ] }] });
  const s = await connect(env({ NAVER_MCP_IMAP_PORT: String(box.port) }));
  try {
    for (const uid of [1, 2, 3]) {
      const r = await s.call('mail_thread', { uid });
      assert.equal(r.isError, false, r.text);
      assert.deepEqual(r.data.messages.map((m) => m.uid), [1, 2, 3], `uid ${uid}에서 시작`);
      assert.equal(r.data.missingEarlier, 1, `uid ${uid}: 못 찾은 앞 메일 수`);
      assert.match(r.data.note, /앞 메일 1통은 찾지 못했어요/);
    }
  } finally { await s.close(); await box.close(); }
});

test('첨부 받기', async () => {
  const s = await connect(env());
  try {
    const r0 = await s.call('mail_read', { uid: 5 });
    assert.equal(r0.data.attachments[0].filename, '가상 보고서.txt');
    const r = await s.call('mail_get_attachment', { uid: 5, index: 0 });
    assert.equal(r.isError, false, r.text);
    const res = r.raw.content.find((c) => c.type === 'resource');
    assert.equal(Buffer.from(res.resource.blob, 'base64').toString(), '첨부 내용입니다');
    const bad = await s.call('mail_get_attachment', { uid: 5, index: 3 });
    assert.equal(bad.isError, true);
  } finally { await s.close(); }
});

test('초안 만들기 → 임시보관함 · 답장 머리글', async () => {
  const s = await connect(env());
  try {
    const r = await s.call('mail_create_draft', { to: ['colleague@example.com'], text: '초안 본문입니다', replyTo: { folder: 'INBOX', uid: 1 } });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.data.folder, '임시보관함');
    const box = imap.boxes.find((b) => b.name === '임시보관함');
    assert.equal(box.messages.length, 1);
    const m = box.messages[0];
    assert.ok(m.flags.has('\\Draft'));
    assert.equal(m.search.subject, 'Re: 분기 회의 안내');
    assert.equal(m.headers.get('in-reply-to'), '<a1@example.com>');
    assert.equal(sent.length, 0, '초안은 보내지 않는다');
  } finally { await s.close(); }
});

test('보내기는 기본값 꺼짐 — 도구가 없고 불러도 실패', async () => {
  const s = await connect(env());
  try {
    const tools = await s.tools();
    assert.ok(!tools.includes('mail_send'));
    const r = await s.call('mail_send', { to: ['someone@example.com'], subject: 'x', text: 'y' });
    assert.equal(r.isError, true);
    assert.equal(sent.length, 0);
  } finally { await s.close(); }
});

test('보내기 켜면 도구가 나오고 destructiveHint가 달림 · 실제로 보냄', async () => {
  const s = await connect(env({ NAVER_MCP_ALLOW_SEND: 'true' }));
  try {
    const list = (await s.client.listTools()).tools;
    const t = list.find((x) => x.name === 'mail_send');
    assert.ok(t);
    assert.equal(t.annotations.destructiveHint, true);
    assert.equal(t.annotations.readOnlyHint, false);
    const r = await s.call('mail_send', { to: ['tester@example.com'], subject: '자기 주소 시험', text: '보내기 시험 본문' });
    assert.equal(r.isError, false, r.text);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].rcpt, ['tester@example.com']);
    // 돌려준 Message-ID가 실제로 보낸 메일의 머리글과 같다
    const hdr = /^message-id:\s*(<[^>]+>)/im.exec(sent[0].raw);
    assert.ok(hdr, 'Message-ID 머리글이 있어야 해');
    assert.equal(r.data.messageId, hdr[1]);
    assert.match(r.data.messageId, /^<[0-9a-f-]{36}@[^>]+>$/);
  } finally { await s.close(); }
});

test('로그인 실패 문구 — 비밀번호 · 내용이 오류문에 없음', async () => {
  const s = await connect(env({ NAVER_APP_PASSWORD: 'wrong-secret-value' }));
  try {
    const r = await s.call('mail_search', {});
    assert.equal(r.isError, true);
    assert.match(r.text, /NAVER_AUTH/);
    assert.match(r.text, /IMAP\/SMTP 사용/);
    assert.ok(!r.text.includes('wrong-secret-value'));
    assert.ok(!s.stderr().includes('wrong-secret-value'));
  } finally { await s.close(); }
});
