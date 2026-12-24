// 파일 선택 창: 진짜 창 대신 가짜 powershell.exe · osascript가 고른 척한다
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { simpleParser } from 'mailparser';
import { startImap } from './fakes/imap.mjs';
import { ROOT, USER, PASS, connect } from './helpers.mjs';
import { FilePicker, WINDOWS_SCRIPT, MAC_SCRIPT, canPickFiles } from '../dist/mail/pick.js';

const skip = process.platform === 'win32' ? '가짜 창은 셸 스크립트라 윈도우에서 건너뜀' : false;
const dir = mkdtempSync(path.join(tmpdir(), 'naver-mcp-pick-'));
const file = (name, body = 'x') => { const p = path.join(dir, name); mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, body); return p; };
const report = file('문서/견적서 (최종) & 100%.txt', '견적 내용');
const table = file('다른 곳/표.csv', 'a,b\n');
const imap = await startImap({ user: USER, password: PASS, mailboxes: [{ name: 'INBOX', messages: [] }, { name: '임시보관함', messages: [] }] });
after(async () => { await imap.close(); rmSync(dir, { recursive: true, force: true }); });

// 가짜 창. 받은 명령줄은 args.txt에 남긴다
function fakeDialog(kind, body) {
  const root = mkdtempSync(path.join(dir, `${kind}-`));
  const exe = kind === 'win32' ? path.join(root, 'System32/WindowsPowerShell/v1.0/powershell.exe') : path.join(root, 'osascript');
  mkdirSync(path.dirname(exe), { recursive: true });
  writeFileSync(exe, `#!/bin/sh\nprintf '%s\\n' "$@" > '${root}/args.txt'\n${body}\n`);
  chmodSync(exe, 0o755);
  return { root, args: () => readFileSync(path.join(root, 'args.txt'), 'utf8'), env: { FAKE_PLATFORM: kind, SystemRoot: root, PATH: `${root}:${process.env.PATH}` } };
}
const picks = (...files) => ['echo PICKED', ...files.map((f) => `echo ${Buffer.from(f).toString('base64')}`)].join('\n');
const serve = (dialog, extra = {}) => connect({
  NAVER_ID: USER, NAVER_APP_PASSWORD: PASS, NAVER_MCP_CALENDAR: 'off',
  NAVER_MCP_IMAP_HOST: '127.0.0.1', NAVER_MCP_IMAP_PORT: String(imap.port), NAVER_MCP_IMAP_SECURE: 'false',
  ...dialog.env, ...extra,
}, { nodeArgs: ['--import', path.join(ROOT, 'test/fakes/as-platform.mjs')] });
const drafts = imap.boxes.find((b) => b.name === '임시보관함').messages;
const lastDraft = async () => simpleParser(drafts.at(-1).raw);

for (const kind of ['win32', 'darwin']) {
  test(`${kind} — 창에서 고른 파일이 폴더와 상관없이 임시저장한 메일에 붙음`, { skip }, async () => {
    const dialog = fakeDialog(kind, picks(report, table));
    const s = await serve(dialog);
    try {
      const p = await s.call('mail_pick_files');
      assert.equal(p.data.status, 'picked', p.text);
      assert.deepEqual(p.data.files.map((f) => f.filename), ['견적서 (최종) & 100%.txt', '표.csv']);
      assert.ok(!p.text.includes(dir), '전체 경로는 대화로 내보내지 않음');
      const d = await s.call('mail_create_draft', { to: ['colleague@example.com'], subject: '고른 파일', text: '첨부합니다', pickId: p.data.pickId });
      assert.equal(d.isError, false, d.text);
      const mail = await lastDraft();
      assert.deepEqual(mail.attachments.map((a) => a.filename), ['견적서 (최종) & 100%.txt', '표.csv']);
      assert.equal(mail.attachments[0].content.toString(), '견적 내용');
      assert.match(dialog.args(), kind === 'win32' ? /-STA\n-Command\n.*Multiselect=\$true/ : /multiple selections allowed/);
    } finally { await s.close(); }
  });

  test(`${kind} — 취소하면 파일이 붙지 않고, 창을 못 열면 폴더 방식을 안내`, { skip }, async () => {
    const no = await serve(fakeDialog(kind, 'echo CANCELLED'));
    const broken = await serve(fakeDialog(kind, 'exit 1'));
    try {
      const r = await no.call('mail_pick_files');
      assert.equal(r.data.status, 'cancelled');
      assert.equal(r.data.pickId, undefined);
      const b = await broken.call('mail_pick_files');
      assert.equal(b.isError, true);
      assert.match(b.text, /첨부할 파일 폴더/);
    } finally { await no.close(); await broken.close(); }
  });
}

test('지어낸 pickId · 폴더 밖 경로로는 붙지 않음', { skip }, async () => {
  const s = await serve(fakeDialog('win32', picks(report)), { NAVER_MCP_ATTACH_DIR: path.dirname(table) });
  try {
    const before = drafts.length;
    for (const bad of [{ pickId: 'deadbeef0000' }, { pickId: report }, { attachments: [report] }]) {
      const r = await s.call('mail_create_draft', { to: ['a@example.com'], subject: 'x', text: 'y', ...bad });
      assert.equal(r.isError, true, JSON.stringify(bad));
    }
    assert.equal(drafts.length, before);
    // 고른 파일과 폴더의 파일을 함께 붙일 수 있다
    const p = await s.call('mail_pick_files');
    const both = await s.call('mail_create_draft', { to: ['a@example.com'], subject: 'x', text: 'y', pickId: p.data.pickId, attachments: ['표.csv'] });
    assert.deepEqual(both.data.attachments.map((a) => a.filename), ['견적서 (최종) & 100%.txt', '표.csv']);
  } finally { await s.close(); }
});

test('서버를 끄면 열려 있던 창도 닫힘', { skip }, async () => {
  const dialog = fakeDialog('win32', `echo $$ > '${dir}/pid'\nexec sleep 60`);
  const s = await serve(dialog);
  const wait = s.call('mail_pick_files').catch(() => null);
  while (!existsSync(path.join(dir, 'pid'))) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 100));
  const pid = Number(readFileSync(path.join(dir, 'pid'), 'utf8'));
  await s.close();
  await wait;
  let alive = true;
  for (let i = 0; i < 60 && alive; i++) { try { process.kill(pid, 0); await new Promise((r) => setTimeout(r, 100)); } catch { alive = false; } }
  assert.equal(alive, false);
});

// ── 기다리기 ── 손으로 여닫는 가짜 창
function manual(ms = { wait: 30, close: 10_000, keep: 10_000 }) {
  const wins = [];
  const picker = new FilePicker(() => {
    let done;
    const w = { result: new Promise((r) => { done = r; }), close: () => { w.closed = true; done(null); }, choose: (f) => done(f) };
    wins.push(w);
    return w;
  }, ms);
  return { picker, wins };
}

test('오래 고르면 끊기 전에 waiting으로 답하고, 이어서 부르면 같은 창의 결과를 받음', async () => {
  const { picker, wins } = manual();
  const a = await picker.pick();
  assert.equal(a.status, 'waiting');
  assert.equal((await picker.pick()).pickId, a.pickId, 'pickId 없이 불러도 창을 하나 더 열지 않음');
  assert.equal(wins.length, 1);
  await assert.rejects(picker.files(a.pickId), /아직 파일을 고르지 않았어요/);
  setTimeout(() => wins[0].choose([report]), 5);
  assert.equal((await picker.pick(a.pickId)).status, 'picked');
  assert.equal((await picker.files(a.pickId)).length, 1);
});

test('아무도 고르지 않으면 창을 닫음 · 닫아 달라고 하면 바로 닫음', async () => {
  const t = manual({ wait: 200, close: 20, keep: 10_000 });
  assert.equal((await t.picker.pick()).status, 'closed');
  assert.equal(t.wins[0].closed, true);
  const m = manual();
  const a = await m.picker.pick();
  assert.equal(m.picker.close(a.pickId).status, 'cancelled');
  assert.equal(m.wins[0].closed, true);
});

test('고른 결과는 시간이 지나면 잊고, 그새 지운 파일은 다시 고르게 함', async () => {
  const old = manual({ wait: 200, close: 10_000, keep: 20 });
  setTimeout(() => old.wins[0].choose([report]), 5);
  const a = await old.picker.pick();
  await new Promise((r) => setTimeout(r, 40));
  await assert.rejects(old.picker.files(a.pickId), /다시 골라 주세요/);
  const gone = file('곧 지울 파일.txt');
  const m = manual({ wait: 200, close: 10_000, keep: 10_000 });
  setTimeout(() => m.wins[0].choose([gone]), 5);
  const b = await m.picker.pick();
  rmSync(gone);
  await assert.rejects(m.picker.files(b.pickId), /다시 골라 주세요/);
});

test('너무 큰 파일 · 너무 많은 파일 · 폴더는 고르자마자 알려 줌', async () => {
  const big = file('큰 파일.bin', '');
  truncateSync(big, 30 * 1024 * 1024);
  const many = Array.from({ length: 21 }, (_, i) => file(`여럿/${i}.txt`));
  for (const [chosen, re] of [[[big], /메일이 너무 커요/], [many, /20개까지/], [[dir], /폴더는 붙일 수 없어요/]]) {
    const m = manual({ wait: 500, close: 10_000, keep: 10_000 });
    setTimeout(() => m.wins[0].choose(chosen), 5);
    await assert.rejects(m.picker.pick(), re);
  }
});

test('창 명령 — 큰따옴표가 없어 명령줄에서 깨지지 않음 · 맨 위에 뜸 · 지원하는 운영체제', () => {
  assert.ok(!WINDOWS_SCRIPT.includes('"') && !WINDOWS_SCRIPT.includes('\n'));
  assert.match(WINDOWS_SCRIPT, /\$w\.Topmost=\$true/);
  assert.match(WINDOWS_SCRIPT, /ShowDialog\(\$w\)/);
  assert.ok(MAC_SCRIPT.includes('activate'));
  assert.deepEqual(['win32', 'darwin', 'linux'].map((p) => canPickFiles(p)), [true, true, false]);
});
