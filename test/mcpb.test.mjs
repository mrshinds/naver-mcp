// 설치 파일(.mcpb) 시험: 설정 화면 값이 Claude 데스크톱과 같은 방식으로 들어갔을 때 묶음 서버가 맞게 켜지는지
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { getMcpConfigForManifest } from '@anthropic-ai/mcpb';
import { startCalDAV } from './fakes/caldav.mjs';
import { startImap } from './fakes/imap.mjs';
import { calendars } from './fixtures.mjs';
import { ROOT, USER, PASS } from './helpers.mjs';

const STAGE = path.join(ROOT, 'build', 'mcpb');
const manifest = JSON.parse(readFileSync(path.join(ROOT, 'mcpb', 'manifest.json'), 'utf8'));
let dav;
let imap;

before(async () => {
  assert.ok(existsSync(path.join(STAGE, 'server', 'index.js')), '먼저 npm run build:mcpb');
  dav = await startCalDAV({ user: USER, password: PASS, calendars: calendars() });
  imap = await startImap({ user: USER, password: PASS, mailboxes: [{ name: 'INBOX', messages: [] }, { name: '임시보관함', messages: [] }] });
});
after(async () => { await dav.close(); await imap.close(); });

// Claude 데스크톱이 하는 것처럼 설정 화면 값으로 실행 설정을 만들고 묶음 서버를 띄운다
async function launch(userConfig, extraEnv = {}) {
  const cfg = await getMcpConfigForManifest({ manifest, extensionPath: STAGE, systemDirs: { HOME: '/tmp', DESKTOP: '/tmp', DOCUMENTS: '/tmp', DOWNLOADS: '/tmp' }, userConfig, pathSeparator: '/' });
  const transport = new StdioClientTransport({ command: process.execPath, args: cfg.args, env: { PATH: process.env.PATH, ...cfg.env, NAVER_MCP_PLACES_FILE: '/tmp/naver-mcp-no-such-dir/places.json', ...extraEnv }, stderr: 'pipe' });
  const client = new Client({ name: 'mcpb-test', version: '0' });
  await client.connect(transport);
  return { client, cfg, tools: async () => (await client.listTools()).tools.map((t) => t.name).sort(), close: () => client.close() };
}

const FAKE_ENDPOINTS = () => ({
  NAVER_MCP_IMAP_HOST: '127.0.0.1', NAVER_MCP_IMAP_PORT: String(imap.port), NAVER_MCP_IMAP_SECURE: 'false',
  NAVER_MCP_CALDAV_URL: dav.url,
});

test('manifest: 환경 변수마다 설정 칸이 있고 비밀 칸 · 위험한 기능 기본값이 맞음', () => {
  const env = manifest.server.mcp_config.env;
  for (const [k, v] of Object.entries(env)) {
    const key = v.match(/^\$\{user_config\.([a-z_]+)\}$/)?.[1];
    assert.ok(key && manifest.user_config[key], `${k} → 설정 칸 없음`);
  }
  for (const k of ['naver_app_password', 'maps_client_secret']) assert.equal(manifest.user_config[k].sensitive, true, k);
  for (const k of ['naver_id', 'maps_client_id', 'home']) assert.notEqual(manifest.user_config[k].sensitive, true, k);
  for (const k of ['allow_send', 'allow_delete', 'allow_organize']) {
    assert.equal(manifest.user_config[k].type, 'boolean');
    assert.equal(manifest.user_config[k].default, false);
  }
  // 설치하면서 바로 묻도록 네이버 아이디 · 비밀번호만 필수, 나머지는 쓰는 기능만 채움
  const required = Object.entries(manifest.user_config).filter(([, u]) => u.required).map(([k]) => k).sort();
  assert.deepEqual(required, ['naver_app_password', 'naver_id']);
  const built = JSON.parse(readFileSync(path.join(STAGE, 'manifest.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(built.version, pkg.version);
});

test('필수 칸(아이디 · 비밀번호)을 비우면 설치 설정이 만들어지지 않음 → Claude 데스크톱이 입력을 물음', async () => {
  const cfg = await getMcpConfigForManifest({ manifest, extensionPath: STAGE, systemDirs: { HOME: '/tmp', DESKTOP: '/tmp', DOCUMENTS: '/tmp', DOWNLOADS: '/tmp' }, userConfig: {}, pathSeparator: '/' });
  assert.equal(cfg, undefined);
});

test('네이버 칸이 비어 넘어와도(글자 그대로) 서버는 연결 점검만 내고 무엇을 넣을지 알려 줌', async () => {
  const s = await launch({ naver_id: '${user_config.naver_id}', naver_app_password: '${user_config.naver_app_password}' });
  try {
    assert.ok(Object.values(s.cfg.env).some((v) => v.startsWith('${user_config.')), '빈 칸은 글자 그대로 넘어옴(실제 동작 재현)');
    assert.deepEqual(await s.tools(), ['naver_mcp_check']);
    const r = await s.client.callTool({ name: 'naver_mcp_check', arguments: {} });
    const text = r.content[0].text;
    assert.match(text, /켜진 기능이 없어요/);
    assert.match(text, /애플리케이션 비밀번호/);
  } finally { await s.close(); }
});

test('아이디 · 비밀번호만 넣고 설치 → 메일 · 캘린더 켜짐, 보내기 · 삭제는 꺼짐', async () => {
  const s = await launch({ naver_id: USER, naver_app_password: PASS }, FAKE_ENDPOINTS());
  try {
    const t = await s.tools();
    assert.ok(t.includes('mail_search') && t.includes('calendar_events'));
    assert.ok(!t.includes('mail_send') && !t.includes('calendar_delete_event') && !t.includes('mail_move') && !t.includes('mail_mark'));
    assert.ok(!t.some((x) => x.startsWith('map_')));
    // 첨부 저장 폴더 칸은 비워 둠 → 글자 그대로 넘어온 값을 폴더로 쓰면 안 됨
    assert.equal(s.cfg.env.NAVER_MCP_DOWNLOAD_DIR, '${user_config.download_dir}');
    const att = (await s.client.listTools()).tools.find((x) => x.name === 'mail_get_attachment');
    assert.match(att.description, /5MB 이하/, '빈 칸을 폴더로 쓰지 않음');
    const draft = (await s.client.listTools()).tools.find((x) => x.name === 'mail_create_draft');
    assert.equal(draft.inputSchema.properties.attachments, undefined, '첨부할 파일 폴더도 마찬가지');
    const r = await s.client.callTool({ name: 'naver_mcp_check', arguments: {} });
    const text = r.content[0].text;
    assert.match(text, /^메일\s+정상\s+편지함/m);
    assert.match(text, /^캘린더\s+정상\s+캘린더 3개 \(읽기 전용 1개\)/m);
    assert.match(text, /^메일 보내기\s+꺼짐/m);
    assert.match(text, /^지도\s+꺼짐/m);
    assert.ok(!text.includes(PASS));
  } finally { await s.close(); }
});

test('체크 칸을 켜면 보내기 · 지우기가 나옴', async () => {
  const s = await launch({ naver_id: USER, naver_app_password: PASS, allow_send: true, allow_delete: true }, FAKE_ENDPOINTS());
  try {
    const t = await s.tools();
    assert.ok(t.includes('mail_send') && t.includes('calendar_delete_event'));
  } finally { await s.close(); }
});

test('비밀번호가 틀리면 점검이 어디서 고칠지 알려 줌', async () => {
  const s = await launch({ naver_id: USER, naver_app_password: 'wrong-secret-value' }, FAKE_ENDPOINTS());
  try {
    const r = await s.client.callTool({ name: 'naver_mcp_check', arguments: {} });
    const text = r.content[0].text;
    assert.match(text, /^연결 점검 결과: 오류 2개를 고쳐야 해요\./);
    assert.match(text, /IMAP\/SMTP 사용/);
    assert.ok(!text.includes('wrong-secret-value'));
  } finally { await s.close(); }
});
