import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { simpleParser } from 'mailparser';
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
      assert.deepEqual(r.data.missingIds, [old], '못 찾은 메일의 고유 번호');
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

test('대화 묶음 · 제목이 바뀐 앞 메일과 뒤 답장도 이음 · 상관없는 메일은 빠짐', async () => {
  const mk = (id, subject, day, extra = {}) => composed({ from: 'a@example.com', to: 'tester@example.com', subject, text: id, messageId: `<${id}@example.com>`, date: new Date(`2026-12-${day}T01:00:00Z`), ...extra });
  const box = await startImap({ user: USER, password: PASS, mailboxes: [
    { name: 'INBOX', messages: [
      { raw: await mk('p1', '처음 제목', '01') },
      { raw: await mk('p3', '새로 붙인 제목', '03', { inReplyTo: '<p2@example.com>', references: '<p1@example.com> <p2@example.com>' }) },
      { raw: await mk('p4', '또 바꾼 제목', '04', { inReplyTo: '<p3@example.com>', references: '<p1@example.com> <p2@example.com> <p3@example.com>' }) },
      { raw: await mk('z1', '상관없는 메일', '05') },
    ] },
    { name: '보낸메일함', specialUse: '\\Sent', messages: [{ raw: await mk('p2', 'Re: 처음 제목', '02', { inReplyTo: '<p1@example.com>', references: '<p1@example.com>' }) }] },
  ] });
  const s = await connect(env({ NAVER_MCP_IMAP_PORT: String(box.port) }));
  try {
    for (const [folder, uid] of [['INBOX', 1], ['보낸메일함', 1], ['INBOX', 2], ['INBOX', 3]]) {
      const r = await s.call('mail_thread', { folder, uid });
      assert.equal(r.isError, false, r.text);
      assert.deepEqual(r.data.messages.map((m) => `${m.folder}:${m.uid}`), ['INBOX:1', '보낸메일함:1', 'INBOX:2', 'INBOX:3'], `${folder} ${uid}에서 시작`);
      assert.equal(r.data.missingEarlier, 0);
      assert.equal(r.data.missingIds, undefined);
    }
  } finally { await s.close(); await box.close(); }
});

test('대화 묶음 · References 없이 In-Reply-To만 있는 바뀐 제목도 고유 번호로 거슬러 찾음', async () => {
  const mk = (id, subject, day, extra = {}) => composed({ from: 'a@example.com', to: 'tester@example.com', subject, text: id, messageId: `<${id}@example.com>`, date: new Date(`2026-12-${day}T01:00:00Z`), ...extra });
  const box = await startImap({ user: USER, password: PASS, mailboxes: [{ name: 'INBOX', messages: [
    { raw: await mk('q1', '하나', '01') },
    { raw: await mk('q2', '둘', '02', { inReplyTo: '<q1@example.com>' }) },
    { raw: await mk('q3', '셋', '03', { inReplyTo: '<q2@example.com>' }) },
    { raw: await mk('q4', '하나의 다른 답', '04', { inReplyTo: '<q1@example.com>' }) },
  ] }] });
  const s = await connect(env({ NAVER_MCP_IMAP_PORT: String(box.port) }));
  try {
    const r = await s.call('mail_thread', { uid: 3 });
    assert.deepEqual(r.data.messages.map((m) => m.uid), [1, 2, 3, 4], r.text);
    assert.equal(r.data.missingEarlier, 0);
  } finally { await s.close(); await box.close(); }
});

// ── 파일 첨부 ──
const outside = mkdtempSync(path.join(tmpdir(), 'naver-mcp-out-'));
const attachDir = path.join(outside, 'attach');
mkdirSync(path.join(attachDir, '하위'), { recursive: true });
mkdirSync(path.join(outside, 'attach-other'));
writeFileSync(path.join(outside, 'secret.txt'), '밖에 있는 비밀');
writeFileSync(path.join(outside, 'attach-other', 'near.txt'), '이름이 비슷한 폴더');
writeFileSync(path.join(attachDir, '가상 견적서 (최종).txt'), '견적 내용');
writeFileSync(path.join(attachDir, '하위', '표.csv'), 'a,b\n1,2\n');
writeFileSync(path.join(attachDir, '.hidden'), '숨긴 파일');
symlinkSync(path.join(outside, 'secret.txt'), path.join(attachDir, 'link.txt'));
symlinkSync(outside, path.join(attachDir, 'linkdir'));
writeFileSync(path.join(attachDir, 'big.bin'), '');
truncateSync(path.join(attachDir, 'big.bin'), 30 * 1024 * 1024);

test('첨부 — 한글 파일 이름과 하위 폴더 파일을 임시저장 · 발송에 붙임', async () => {
  const s = await connect(env({ NAVER_MCP_ATTACH_DIR: attachDir, NAVER_MCP_ALLOW_SEND: 'true' }));
  try {
    const names = ['가상 견적서 (최종).txt'.normalize('NFD'), '하위/표.csv'];
    const r = await s.call('mail_create_draft', { to: ['colleague@example.com'], subject: '첨부 시험', text: '파일을 붙입니다', attachments: names });
    assert.equal(r.isError, false, r.text);
    assert.deepEqual(r.data.attachments.map((a) => a.filename), ['가상 견적서 (최종).txt', '표.csv']);
    const box = imap.boxes.find((b) => b.name === '임시보관함');
    const p = await simpleParser(box.messages.at(-1).raw);
    assert.deepEqual(p.attachments.map((a) => a.filename), ['가상 견적서 (최종).txt', '표.csv']);
    assert.equal(p.attachments[0].content.toString(), '견적 내용');
    const before = sent.length;
    const full = await s.call('mail_send', { to: ['tester@example.com'], subject: '첨부 발송', text: '본문', attachments: [path.join(attachDir, '하위', '표.csv')] });
    assert.equal(full.isError, false, full.text);
    assert.equal(sent.length, before + 1);
    assert.equal((await simpleParser(sent.at(-1).raw)).attachments[0].filename, '표.csv');
  } finally { await s.close(); }
});

test('첨부 — 폴더 밖 파일은 어떤 길로도 붙지 않음', async () => {
  const s = await connect(env({ NAVER_MCP_ATTACH_DIR: attachDir, NAVER_MCP_ALLOW_SEND: 'true' }));
  try {
    const box = imap.boxes.find((b) => b.name === '임시보관함');
    const drafts = box.messages.length;
    const mails = sent.length;
    for (const bad of ['../secret.txt', path.join(outside, 'secret.txt'), 'link.txt', 'linkdir/secret.txt', '하위/../../secret.txt', '../attach-other/near.txt', '.hidden', '/etc/hostname', '../없는파일.txt', '', '.']) {
      for (const tool of ['mail_create_draft', 'mail_send']) {
        const r = await s.call(tool, { to: ['colleague@example.com'], subject: 'x', text: 'y', attachments: [bad] });
        assert.equal(r.isError, true, `${tool} ${bad}`);
        assert.match(r.text, /OUTSIDE_FOLDER/, `${tool} ${bad}: ${r.text}`);
        assert.ok(!r.text.includes('secret'), '폴더 밖 파일 이름이나 유무를 알려 주지 않음');
      }
    }
    assert.equal(box.messages.length, drafts, '임시저장된 메일 없음');
    assert.equal(sent.length, mails, '보낸 메일 없음');
  } finally { await s.close(); }
});

test('첨부 — 없는 파일이면 있는 파일을 알려 줌 · 폴더는 거절 · 너무 크면 보내기 전에 거절', async () => {
  const s = await connect(env({ NAVER_MCP_ATTACH_DIR: attachDir }));
  try {
    const none = await s.call('mail_create_draft', { to: ['a@example.com'], subject: 'x', text: 'y', attachments: ['없는 파일.pdf'] });
    assert.match(none.text, /NOT_FOUND.*가상 견적서 \(최종\)\.txt/);
    assert.ok(!none.text.includes('.hidden'));
    const dir = await s.call('mail_create_draft', { to: ['a@example.com'], subject: 'x', text: 'y', attachments: ['하위'] });
    assert.match(dir.text, /폴더는 붙일 수 없어요/);
    const big = await s.call('mail_create_draft', { to: ['a@example.com'], subject: 'x', text: 'y', attachments: ['big.bin'] });
    assert.match(big.text, /TOO_LARGE.*41\.1MB.*38\.0MB/);
  } finally { await s.close(); }
});

test('첨부 — 폴더를 정하지 않으면 붙일 칸이 없음', async () => {
  const off = await connect(env());
  const on = await connect(env({ NAVER_MCP_ATTACH_DIR: attachDir }));
  try {
    const shape = async (s) => (await s.client.listTools()).tools.find((t) => t.name === 'mail_create_draft');
    assert.equal((await shape(off)).inputSchema.properties.attachments, undefined);
    assert.match((await shape(off)).description, /파일은 붙일 수 없어요/);
    assert.ok((await shape(on)).inputSchema.properties.attachments);
  } finally { await off.close(); await on.close(); }
});

// ── 메일 정리 ──
const tidyBox = async (extra = {}) => startImap({ user: USER, password: PASS, ...extra, mailboxes: [
  { name: 'INBOX', messages: await Promise.all([1, 2, 3].map(async (n) => ({ raw: await composed({ from: 'news@example.com', to: 'tester@example.com', subject: `소식지 ${n}`, text: 'x', messageId: `<n${n}@example.com>` }) }))) },
  { name: '소식', messages: [{ raw: await composed({ from: 'x@example.com', subject: '먼저 있던 메일', text: 'x' }) }] },
  { name: '휴지통', specialUse: '\\Trash', messages: [] },
  { name: '보낸메일함', specialUse: '\\Sent', messages: [{ raw: await composed({ from: 'tester@example.com', to: 'x@example.com', subject: '보낸 메일', text: 'x' }) }] },
  { name: '임시보관함', messages: [] },
] });

test('메일 옮기기 — 새 uid를 돌려주고, 그 uid로 되돌릴 수 있음', async () => {
  const box = await tidyBox();
  const s = await connect(env({ NAVER_MCP_IMAP_PORT: String(box.port), NAVER_MCP_ALLOW_ORGANIZE: 'true' }));
  const names = (n) => box.boxes.find((b) => b.name === n).messages.map((m) => m.search.subject);
  try {
    const r = await s.call('mail_move', { uids: [1, 3, 99], to: '소식' });
    assert.equal(r.isError, false, r.text);
    assert.deepEqual(r.data.messages.map((m) => [m.uid, m.newUid, m.subject]), [[1, 2, '소식지 1'], [3, 3, '소식지 3']]);
    assert.deepEqual(r.data.notFound, [99]);
    assert.deepEqual(names('INBOX'), ['소식지 2']);
    const back = await s.call('mail_move', { folder: '소식', uids: r.data.messages.map((m) => m.newUid), to: 'INBOX' });
    assert.equal(back.isError, false, back.text);
    assert.deepEqual(names('INBOX').sort(), ['소식지 1', '소식지 2', '소식지 3']);
    assert.deepEqual(names('소식'), ['먼저 있던 메일']);
    const trash = await s.call('mail_move', { uids: [2], to: '휴지통' });
    assert.match(trash.data.note, /휴지통의 메일은 시간이 지나면/);
    assert.match((await s.call('mail_move', { uids: [1], to: '없는 편지함' })).text, /NOT_FOUND/);
    assert.match((await s.call('mail_move', { uids: [1], to: 'INBOX' })).text, /BAD_INPUT/);
    assert.equal(r.data.reversible, true);
    // 네이버는 임시보관함과 보낸메일함으로 옮기지 못하게 한다 → 미리 알리고, 꺼낼 때는 되돌릴 수 없다고 밝힌다
    for (const to of ['보낸메일함', '임시보관함']) assert.match((await s.call('mail_move', { uids: [1], to })).text, /UNSUPPORTED.*옮기지 못하게/);
    const out = await s.call('mail_move', { folder: '보낸메일함', uids: [1], to: '소식' });
    assert.equal(out.data.reversible, false);
    assert.match(out.data.note, /되돌릴 수 없어요/);
    assert.equal((await s.call('mail_move', { uids: Array.from({ length: 51 }, (_, i) => i + 1), to: '소식' })).isError, true, '한 번에 50통까지');
  } finally { await s.close(); await box.close(); }
});

test('메일 옮기기 — 서버가 옮기기를 지원하지 않으면 지우는 방식으로 바꾸지 않고 멈춤', async () => {
  const box = await tidyBox({ move: false });
  const s = await connect(env({ NAVER_MCP_IMAP_PORT: String(box.port), NAVER_MCP_ALLOW_ORGANIZE: 'true' }));
  try {
    assert.match((await s.call('mail_move', { uids: [1], to: '소식' })).text, /UNSUPPORTED/);
    assert.equal(box.boxes[0].messages.length, 3);
    assert.ok(!box.log.includes('COPY') && !box.log.includes('EXPUNGE') && !box.log.includes('STORE'));
  } finally { await s.close(); await box.close(); }
});

test('읽음 · 별표 바꾸기 — 넣은 항목만 바뀜', async () => {
  const box = await tidyBox();
  const s = await connect(env({ NAVER_MCP_IMAP_PORT: String(box.port), NAVER_MCP_ALLOW_ORGANIZE: 'true' }));
  const flags = (uid) => [...box.boxes[0].messages.find((m) => m.uid === uid).flags].sort();
  try {
    const r = await s.call('mail_mark', { uids: [1, 2], read: true, starred: true });
    assert.equal(r.isError, false, r.text);
    assert.deepEqual(r.data.messages.map((m) => [m.uid, m.unread, m.starred]), [[1, false, true], [2, false, true]]);
    await s.call('mail_mark', { uids: [1], starred: false });
    assert.deepEqual(flags(1), ['\\Seen']);
    await s.call('mail_mark', { uids: [2], read: false });
    assert.deepEqual(flags(2), ['\\Flagged']);
    assert.deepEqual(flags(3), []);
    assert.match((await s.call('mail_mark', { uids: [1] })).text, /BAD_INPUT/);
  } finally { await s.close(); await box.close(); }
});

test('대화 묶음 · 고유 번호의 대소문자를 그대로 써서 찾고, 답장 헤더에도 그대로 넣음', async () => {
  const mk = (id, subject, day, extra = {}) => composed({ from: 'a@example.com', to: 'tester@example.com', subject, text: 'x', messageId: `<${id}@Mail.Example.com>`, date: new Date(`2026-12-${day}T01:00:00Z`), ...extra });
  const box = await startImap({ user: USER, password: PASS, mailboxes: [
    { name: 'INBOX', messages: [
      { raw: await mk('CAO-Aa1', '처음 제목', '01') },
      { raw: await mk('CAO-Bb2', '바뀐 제목', '02', { inReplyTo: '<CAO-Aa1@Mail.Example.com>' }) },
      { raw: await mk('CAO-Cc3', '없는 메일의 답', '03', { inReplyTo: '<Gone-Dd4@Mail.Example.com>' }) },
    ] },
    { name: '임시보관함', messages: [] },
  ] });
  const s = await connect(env({ NAVER_MCP_IMAP_PORT: String(box.port) }));
  try {
    const r = await s.call('mail_thread', { uid: 2 });
    assert.deepEqual(r.data.messages.map((m) => m.uid), [1, 2], r.text);
    const gone = await s.call('mail_thread', { uid: 3 });
    assert.deepEqual(gone.data.missingIds, ['<Gone-Dd4@Mail.Example.com>']);
    await s.call('mail_create_draft', { to: ['a@example.com'], text: '답장', replyTo: { folder: 'INBOX', uid: 2 } });
    assert.equal(box.boxes[1].messages[0].headers.get('references'), '<CAO-Bb2@Mail.Example.com>');
  } finally { await s.close(); await box.close(); }
});
