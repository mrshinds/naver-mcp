// 설치 마법사(npx naver-mcp setup) 시험 — 입력을 흘려 넣어 끝까지 돌린다
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startCalDAV } from './fakes/caldav.mjs';
import { startImap } from './fakes/imap.mjs';
import { SMTPServer } from 'smtp-server';
import { calendars } from './fixtures.mjs';
import { ROOT, USER, PASS } from './helpers.mjs';

let dav;
let imap;
let smtp;
before(async () => {
  dav = await startCalDAV({ user: USER, password: PASS, calendars: calendars() });
  imap = await startImap({ user: USER, password: PASS, mailboxes: [{ name: 'INBOX', messages: [] }] });
  smtp = new SMTPServer({ secure: false, allowInsecureAuth: true, disabledCommands: ['STARTTLS'], logger: false, onAuth(a, _s, cb) { cb(a.username === USER && a.password === PASS ? null : new Error('bad'), { user: a.username }); } });
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
});
after(async () => { await dav.close(); await imap.close(); await new Promise((r) => smtp.close(r)); });

// 답: 아이디, 비밀번호, 지도 ID, 지도 Secret, 집, 자주 가는 곳, 첨부 폴더, 보내기?, 지우기?, 정리?, (점검 실패 시 계속?), 어디에?
function runSetup(answers, args = []) {
  return new Promise((resolve) => {
    const ch = spawn(process.execPath, [path.join(ROOT, 'dist/index.js'), 'setup', ...args], {
      env: { PATH: process.env.PATH, NAVER_MCP_PLACES_FILE: path.join(tmpdir(), 'naver-mcp-no-such-dir', 'places.json'), NAVER_MCP_IMAP_HOST: '127.0.0.1', NAVER_MCP_IMAP_PORT: String(imap.port), NAVER_MCP_IMAP_SECURE: 'false', NAVER_MCP_CALDAV_URL: dav.url, NAVER_MCP_SMTP_HOST: '127.0.0.1', NAVER_MCP_SMTP_PORT: String(smtp.server.address().port), NAVER_MCP_SMTP_SECURE: 'false' },
    });
    let out = '';
    ch.stdout.on('data', (d) => { out += d; });
    ch.stderr.on('data', (d) => { out += d; });
    ch.stdin.end(answers.join('\n') + '\n');
    ch.on('close', (code) => resolve({ code, out }));
  });
}

test('마법사 → 점검 통과 → 설정 JSON', async () => {
  const r = await runSetup([USER, PASS, '', '', '가상시 예시길 22', '', '', 'n', 'n', 'n'], ['--client', 'json']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^메일\s+정상/m);
  assert.match(r.out, /^캘린더\s+정상/m);
  const json = JSON.parse(r.out.slice(r.out.indexOf('{\n  "mcpServers"')));
  assert.deepEqual(json.mcpServers.naver.args, ['-y', 'naver-mcp']);
  assert.equal(json.mcpServers.naver.env.NAVER_ID, USER);
  assert.equal(json.mcpServers.naver.env.NAVER_MCP_HOME, '가상시 예시길 22');
  assert.equal(json.mcpServers.naver.env.NAVER_MCP_ALLOW_SEND, undefined, '보내기는 묻는 말에 n이면 안 들어감');
  assert.equal(json.mcpServers.naver.env.NAVER_MAPS_CLIENT_ID, undefined, '건너뛴 칸은 안 들어감');
});

test('마법사 → Claude 데스크톱 설정에 넣기 · 기존 설정은 남기고 백업', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'naver-mcp-desktop-'));
  const file = path.join(dir, 'claude_desktop_config.json');
  writeFileSync(file, JSON.stringify({ mcpServers: { other: { command: 'x' } }, theme: 'dark' }));
  const r = await runSetup([USER, PASS, '', '', '', '회사=가상시 테스트로 1', '', 'y', 'n', 'y'], ['--client', 'desktop', '--desktop-config', file]);
  assert.equal(r.code, 0, r.out);
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(cfg.theme, 'dark');
  assert.equal(cfg.mcpServers.other.command, 'x');
  assert.equal(cfg.mcpServers.naver.env.NAVER_MCP_ALLOW_SEND, 'true');
  assert.equal(cfg.mcpServers.naver.env.NAVER_MCP_ALLOW_ORGANIZE, 'true');
  assert.equal(cfg.mcpServers.naver.env.NAVER_MCP_PLACES, '회사=가상시 테스트로 1');
  assert.equal(cfg.mcpServers.naver.env.NAVER_MCP_ALLOW_DELETE, undefined);
  assert.match(r.out, /^메일 보내기\s+정상\s+보낼 때마다 확인을 받아요/m);
  assert.ok(readdirSync(dir).some((f) => f.includes('.bak-')), '백업 파일');
});

test('점검이 실패하면 묻고, 아니라고 하면 설정을 넣지 않음', async () => {
  const r = await runSetup([USER, 'wrong-secret-value', '', '', '', '', '', 'n', 'n', 'n', 'n'], ['--client', 'json']);
  assert.equal(r.code, 1);
  assert.match(r.out, /오류 2개를 고쳐야 해요/);
  assert.match(r.out, /설정을 넣지 않고 마쳤어요/);
  assert.ok(!r.out.includes('"mcpServers"'));
  assert.ok(!r.out.includes('wrong-secret-value'), '틀린 비밀번호도 화면에 다시 안 나옴');
});
