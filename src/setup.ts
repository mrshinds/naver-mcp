// npx naver-mcp setup — 대화형 설치 마법사 (Claude Code · Claude 데스크톱 · 다른 프로그램)
// 열쇠를 묻고, 바로 연결 점검을 한 뒤, 고른 프로그램에 설정을 넣는다.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { Writable } from 'node:stream';
import { loadConfig } from './config.js';
import { runChecks, formatChecks } from './check.js';

type Env = Record<string, string>;

const FIELDS: { key: string; ask: string; secret?: boolean; group: string }[] = [
  { key: 'NAVER_ID', ask: '네이버 아이디', group: '메일 · 달력' },
  { key: 'NAVER_APP_PASSWORD', ask: '애플리케이션 비밀번호 (2단계 인증에서 만든 것)', secret: true, group: '메일 · 달력' },
  { key: 'NAVER_MAPS_CLIENT_ID', ask: 'Maps Client ID', group: '지도' },
  { key: 'NAVER_MAPS_CLIENT_SECRET', ask: 'Maps Client Secret', secret: true, group: '지도' },
  { key: 'NAVER_API_HUB_CLIENT_ID', ask: 'API HUB Client ID', group: '장소 검색' },
  { key: 'NAVER_API_HUB_CLIENT_SECRET', ask: 'API HUB Client Secret', secret: true, group: '장소 검색' },
  { key: 'NAVER_MCP_HOME', ask: '출발지(집) 주소 — 「몇 시에 나가야 해?」에 씀', group: '출발지' },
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
    try { cur = raw.trim() ? JSON.parse(raw) : {}; } catch { throw new Error('기존 Claude 데스크톱 설정 파일을 읽지 못했어 (JSON 형식 오류). 손대지 않았어'); }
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
    console.log('쓰려는 기능의 열쇠만 넣으면 돼. 모르는 칸은 Enter로 건너뛰어.\n');
    const env: Env = {};
    let group = '';
    for (const f of FIELDS) {
      if (f.group !== group) { group = f.group; console.log(`— ${group}`); }
      const v = await p.ask(`  ${f.ask}`, { secret: f.secret });
      if (v) env[f.key] = v;
    }
    console.log('— 위험한 기능 (기본값 꺼짐)');
    if (env.NAVER_ID && await p.yes('  메일을 바로 보내도 될까? 꺼 두면 임시보관함에 초안만 넣어', false)) env.NAVER_MCP_ALLOW_SEND = 'true';
    if (env.NAVER_ID && await p.yes('  일정 지우기를 허용할까?', false)) env.NAVER_MCP_ALLOW_DELETE = 'true';

    console.log('\n연결을 점검하고 있어…');
    // 시험용 주소 바꾸기(NAVER_MCP_*_HOST 등)는 지금 환경에서 그대로 이어받는다
    const checkEnv = { ...process.env, ...env };
    const items = await runChecks(loadConfig(checkEnv));
    console.log('\n' + formatChecks(items) + '\n');
    if (items.some((x) => x.status === 'fail') && !(await p.yes('고칠 것이 있어. 그래도 설정을 넣을까?', false))) {
      console.log('설정을 넣지 않고 끝냈어. 고친 뒤 다시 `npx naver-mcp setup`을 실행해 줘');
      return 1;
    }

    const cli = hasClaudeCli();
    let target = flag('client');
    if (!target) {
      console.log('어디에 넣을까?');
      console.log(`  1) Claude Code${cli ? '' : ' (claude 명령을 찾지 못함)'}`);
      console.log('  2) Claude 데스크톱 — 설치 파일(.mcpb)을 쓰면 비밀번호가 안전하게 보관돼서 더 권해');
      console.log('  3) 다른 프로그램 — 설정 JSON을 보여 줌');
      const a = await p.ask('번호');
      target = a === '1' ? 'code' : a === '2' ? 'desktop' : 'json';
    }

    if (target === 'code') {
      if (!cli) { console.log('claude 명령을 찾지 못했어. Claude Code를 설치한 뒤 다시 실행하거나 3번으로 JSON을 받아 줘'); return 1; }
      const args = ['mcp', 'add', 'naver', '--scope', 'user', ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), '--', 'npx', '-y', 'naver-mcp'];
      const r = spawnSync(process.platform === 'win32' ? 'claude.cmd' : 'claude', args, { stdio: 'inherit', shell: process.platform === 'win32' });
      if (r.status !== 0) { console.log('Claude Code에 넣지 못했어'); return 1; }
      console.log('Claude Code에 넣었어. 새 세션부터 naver 도구가 보여');
    } else if (target === 'desktop') {
      const file = flag('desktop-config') || desktopConfigPath();
      writeDesktopConfig(file, env);
      console.log(`Claude 데스크톱 설정에 넣었어 (기존 파일은 .bak으로 남김). Claude 데스크톱을 다시 시작해 줘`);
      console.log('참고: 이 방식은 열쇠가 설정 파일에 그대로 적혀. 설치 파일(.mcpb)은 비밀번호 칸을 안전하게 보관해');
    } else {
      console.log('아래 내용을 쓰는 프로그램의 MCP 설정에 넣어 줘 (열쇠가 그대로 들어 있으니 남과 나누지 마):\n');
      console.log(JSON.stringify({ mcpServers: { naver: serverEntry(env) } }, null, 2));
    }
    return 0;
  } finally {
    p.close();
  }
}
