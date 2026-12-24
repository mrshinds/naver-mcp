// npx naver-mcp setup — 대화형 설치 마법사 (Claude Code · Claude 데스크톱 · 다른 프로그램)
// 인증 정보를 묻고, 바로 연결 점검을 한 뒤, 고른 프로그램에 설정을 넣는다.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { Writable } from 'node:stream';
import { loadConfig } from './config.js';
import { runChecks, formatChecks } from './check.js';

type Env = Record<string, string>;

const FIELDS: { key: string; ask: string; secret?: boolean; group: string; maps?: true }[] = [
  { key: 'NAVER_ID', ask: '네이버 아이디', group: '메일 · 캘린더' },
  { key: 'NAVER_APP_PASSWORD', ask: '애플리케이션 비밀번호 (2단계 인증에서 만든 비밀번호)', secret: true, group: '메일 · 캘린더' },
  { key: 'NAVER_MAPS_CLIENT_ID', ask: 'Maps Client ID', group: '지도' },
  { key: 'NAVER_MAPS_CLIENT_SECRET', ask: 'Maps Client Secret', secret: true, group: '지도' },
  { key: 'NAVER_MCP_HOME', ask: '출발지 주소 (「몇 시에 나가야 해?」라고 물을 때 써요)', group: '출발지' },
  { key: 'NAVER_MCP_PLACES', ask: '자주 가는 곳 (회사=도로명 주소; 학원=도로명 주소. 비워 두고 대화에서 등록해도 돼요)', group: '출발지' },
  { key: 'NAVER_MCP_WORK_HOURS', ask: '근무 시간 (평일 09:00-18:00. 이 시간 일정은 「회사」에서 출발하는 것으로 계산해요)', group: '출발지', maps: true },
  { key: 'NAVER_MCP_CAR_FUEL', ask: '내 차 연료 (휘발유, 고급휘발유, 경유, LPG, 전기. 유류비 계산에 써요)', group: '내 차', maps: true },
  { key: 'NAVER_MCP_CAR_MILEAGE', ask: '내 차 연비 (km/L, 예: 12.5)', group: '내 차', maps: true },
  { key: 'NAVER_MCP_ATTACH_DIR', ask: '첨부할 파일 폴더 (비워 둬도 파일 선택 창에서 골라 붙일 수 있어요)', group: '파일 첨부' },
];

class Prompt {
  private rl: readline.Interface;
  private queue: string[] = [];
  private waiters: ((s: string | null) => void)[] = [];
  private closed = false;
  private muted = false;
  private tty = !!process.stdin.isTTY;

  constructor() {
    const output = new Writable({
      write: (chunk: Buffer, _enc: string, cb: () => void) => { if (!this.muted) process.stdout.write(chunk); cb(); },
    });
    this.rl = readline.createInterface({ input: process.stdin, output, terminal: this.tty });
    this.rl.on('line', (l) => { const w = this.waiters.shift(); if (w) w(l); else this.queue.push(l); });
    this.rl.on('close', () => { this.closed = true; this.waiters.splice(0).forEach((w) => w(null)); });
  }

  async ask(q: string, { secret = false } = {}): Promise<string> {
    process.stdout.write(`${q}: `);
    if (secret && this.tty) this.muted = true;
    const line = this.queue.length ? this.queue.shift()! : this.closed ? null : await new Promise<string | null>((r) => this.waiters.push(r));
    this.muted = false;
    if (secret && this.tty) process.stdout.write('\n');
    if (!this.tty) process.stdout.write('\n');
    return (line ?? '').trim();
  }

  async yes(q: string, def: boolean) {
    const a = (await this.ask(`${q} ${def ? '[Y/n]' : '[y/N]'}`)).toLowerCase();
    return a ? /^(y|yes|네|ㅇ)/.test(a) : def;
  }

  close() { this.rl.close(); }
}

export function desktopConfigPath() {
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  return path.join(os.homedir(), '.config', 'Claude', 'claude_desktop_config.json');
}

export function serverEntry(env: Env) {
  return { command: 'npx', args: ['-y', 'naver-mcp'], env };
}

export function writeDesktopConfig(file: string, env: Env) {
  let cur: { mcpServers?: Record<string, unknown> } = {};
  if (existsSync(file)) {
    const raw = readFileSync(file, 'utf8');
    try { cur = raw.trim() ? JSON.parse(raw) : {}; } catch { throw new Error('Claude 데스크톱 설정 파일을 읽지 못했어요. JSON 형식에 오류가 있어 파일은 그대로 두었어요.'); }
    copyFileSync(file, `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  } else {
    mkdirSync(path.dirname(file), { recursive: true });
  }
  cur.mcpServers = { ...(cur.mcpServers || {}), naver: serverEntry(env) };
  writeFileSync(file, JSON.stringify(cur, null, 2) + '\n');
}

function hasClaudeCli() {
  const r = spawnSync(process.platform === 'win32' ? 'claude.cmd' : 'claude', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' });
  return r.status === 0;
}

export async function runSetup(argv: string[]) {
  const p = new Prompt();
  const flag = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
  try {
    console.log('naver-mcp 설치 마법사');
    console.log('쓰려는 기능의 인증 정보만 넣으면 돼요. 모르는 칸은 Enter를 눌러 건너뛰세요.\n');
    const env: Env = {};
    let group = '';
    for (const f of FIELDS) {
      if (f.maps && !env.NAVER_MAPS_CLIENT_ID) continue; // 지도를 쓰지 않으면 물을 필요가 없다
      if (f.group !== group) { group = f.group; console.log(`— ${group}`); }
      const v = await p.ask(`  ${f.ask}`, { secret: f.secret });
      if (v) env[f.key] = v;
    }
    console.log('주의가 필요한 기능 (기본값은 꺼짐)');
    if (env.NAVER_ID && await p.yes('  메일을 바로 보낼 수 있게 할까요? 꺼 두면 임시보관함에 임시저장만 해요', false)) env.NAVER_MCP_ALLOW_SEND = 'true';
    if (env.NAVER_ID && await p.yes('  일정 삭제를 허용할까요?', false)) env.NAVER_MCP_ALLOW_DELETE = 'true';
    if (env.NAVER_ID && await p.yes('  메일을 옮기고, 읽음과 별표를 바꾸고, 편지함을 만들거나 삭제할 수 있게 할까요?', false)) env.NAVER_MCP_ALLOW_ORGANIZE = 'true';

    console.log('\n연결을 점검하고 있어요.');
    // 시험용 주소 바꾸기(NAVER_MCP_*_HOST 등)는 지금 환경에서 그대로 이어받는다
    const checkEnv = { ...process.env, ...env };
    const items = await runChecks(loadConfig(checkEnv));
    console.log('\n' + formatChecks(items) + '\n');
    if (items.some((x) => x.status === 'fail') && !(await p.yes('고칠 곳이 있어요. 그래도 설정을 넣을까요?', false))) {
      console.log('설정을 넣지 않고 마쳤어요. 고친 뒤 `npx naver-mcp setup`을 다시 실행해 주세요.');
      return 1;
    }

    const cli = hasClaudeCli();
    let target = flag('client');
    if (!target) {
      console.log('어느 프로그램에 설정을 넣을까요?');
      console.log(`  1) Claude Code${cli ? '' : ' (claude 명령을 찾지 못했어요)'}`);
      console.log('  2) Claude 데스크톱 (설치 파일 .mcpb를 쓰면 비밀번호를 더 안전하게 보관해요)');
      console.log('  3) 다른 프로그램 (설정 JSON을 보여 드려요)');
      const a = await p.ask('번호를 입력하세요');
      target = a === '1' ? 'code' : a === '2' ? 'desktop' : 'json';
    }

    if (target === 'code') {
      if (!cli) { console.log('claude 명령을 찾지 못했어요. Claude Code를 설치한 뒤 다시 실행하거나, 3번을 골라 설정 JSON을 받아 주세요.'); return 1; }
      const args = ['mcp', 'add', 'naver', '--scope', 'user', ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), '--', 'npx', '-y', 'naver-mcp'];
      const r = spawnSync(process.platform === 'win32' ? 'claude.cmd' : 'claude', args, { stdio: 'inherit', shell: process.platform === 'win32' });
      if (r.status !== 0) { console.log('Claude Code에 설정을 넣지 못했어요.'); return 1; }
      console.log('Claude Code에 설정을 넣었어요. 새 세션부터 naver-mcp 도구가 보여요.');
    } else if (target === 'desktop') {
      const file = flag('desktop-config') || desktopConfigPath();
      writeDesktopConfig(file, env);
      console.log('Claude 데스크톱 설정에 넣었어요. 원래 파일은 .bak으로 남겨 두었어요. Claude 데스크톱을 다시 시작해 주세요.');
      console.log('이 방식은 인증 정보가 설정 파일에 그대로 적혀요. 설치 파일(.mcpb)을 쓰면 비밀번호를 안전하게 보관해요.');
    } else {
      console.log('아래 내용을 쓰는 프로그램의 MCP 설정에 넣어 주세요. 인증 정보가 그대로 들어 있으니 다른 사람과 나누지 마세요.\n');
      console.log(JSON.stringify({ mcpServers: { naver: serverEntry(env) } }, null, 2));
    }
    return 0;
  } finally {
    p.close();
  }
}
