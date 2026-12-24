// 메일에 붙일 파일을 사용자가 직접 고르는 창. naver-mcp가 실행되는 컴퓨터에 운영체제의 파일 선택 창을 띄운다.
// 여기서 고른 파일은 사용자가 손으로 정한 것이라 폴더를 제한하지 않는다. 고른 파일의 전체 경로는 대화로 내보내지 않는다.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { ToolError } from '../util.js';
import { checkTotal, type FoundFile } from './attach.js';

const TITLE = '메일에 붙일 파일 고르기';

// 도구 호출 하나가 60초를 넘기면 끊는 프로그램이 있어, 그 전에 「아직 고르는 중」이라고 답하고 다시 부르게 한다
export const WAIT_MS = 40_000;
// 아무도 고르지 않으면 창을 닫는다
export const CLOSE_MS = 5 * 60_000;
// 고른 결과를 기억하는 시간
export const KEEP_MS = 30 * 60_000;

export const canPickFiles = (platform: NodeJS.Platform = process.platform) => platform === 'win32' || platform === 'darwin';

// 경로는 base64로 받는다. 콘솔 글자 코드에 따라 한글 이름이 깨지는 일을 막기 위해서다.
// 큰따옴표를 쓰지 않아 명령줄로 넘길 때 따로 바꿀 것이 없다.
// 주인 창을 맨 위에 두면 거기에 딸린 선택 창도 다른 창 위에 뜬다. 숨겼다 다시 여는 것은 숨은 콘솔로 시작한 프로세스의 첫 창이 숨은 채 열리기 때문이다.
// WPF를 쓰면 고해상도 화면에서 창이 흐려지지 않는다.
export const WINDOWS_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName PresentationFramework',
  '$w=New-Object System.Windows.Window',
  "$w.Title='naver-mcp'",
  "$w.WindowStyle='None'",
  '$w.AllowsTransparency=$true',
  '$w.Opacity=0',
  '$w.Width=1',
  '$w.Height=1',
  "$w.WindowStartupLocation='CenterScreen'",
  '$w.Topmost=$true',
  '$w.Show()',
  '$w.Hide()',
  '$w.Show()',
  '[void]$w.Activate()',
  '$d=New-Object Microsoft.Win32.OpenFileDialog',
  `$d.Title='${TITLE}'`,
  "$d.Filter='모든 파일|*.*'",
  '$d.Multiselect=$true',
  '$picked=$d.ShowDialog($w)',
  '$w.Close()',
  "if($picked){'PICKED';foreach($f in $d.FileNames){[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($f))}}else{'CANCELLED'}",
].join(';');

export const MAC_SCRIPT = [
  'activate',
  'try',
  `set picked to choose file with prompt "${TITLE}" with multiple selections allowed`,
  'on error number -128',
  'return "CANCELLED"',
  'end try',
  'set out to "PICKED"',
  'repeat with f in picked',
  'set out to out & linefeed & (do shell script "printf %s " & quoted form of (POSIX path of f) & " | base64")',
  'end repeat',
  'return out',
];

export interface OpenWindow { result: Promise<string[] | null>; close: () => void }

const failed = () => new ToolError('PICKER', '파일 선택 창을 열지 못했어요. 설정에서 「첨부할 파일 폴더」를 정하면 그 폴더의 파일을 붙일 수 있어요.');

// 창을 띄운다. 고르면 경로 목록, 취소하면 null
export function openWindow(): OpenWindow {
  const [cmd, args] = process.platform === 'win32'
    ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NoLogo', '-STA', '-Command', WINDOWS_SCRIPT]]
    : ['osascript', MAC_SCRIPT.flatMap((l) => ['-e', l])];
  const ch = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const kill = () => { ch.kill(); };
  // 창이 열려 있어도 서버는 끝날 수 있어야 한다. Claude와 연결이 끊기거나 서버가 끝나면 창도 닫는다
  ch.unref();
  (ch.stdout as unknown as { unref?: () => void }).unref?.();
  process.once('exit', kill);
  process.stdin.once('end', kill).once('close', kill);
  let out = '';
  ch.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; });
  const result = new Promise<string[] | null>((resolve, reject) => {
    ch.on('error', () => reject(failed()));
    ch.on('close', () => {
      process.off('exit', kill);
      process.stdin.off('end', kill).off('close', kill);
      const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines[0] === 'CANCELLED') resolve(null);
      else if (lines[0] === 'PICKED' && lines.length > 1) resolve(lines.slice(1).map((l) => Buffer.from(l, 'base64').toString('utf8')));
      else reject(failed());
    });
  });
  return { result, close: kill };
}

type State =
  | { status: 'waiting' }
  | { status: 'picked'; files: FoundFile[] }
  | { status: 'cancelled' }
  | { status: 'closed' }
  | { status: 'failed'; error: unknown };

interface Pick { id: string; state: State; settled: Promise<void>; close: (as: 'closed' | 'cancelled') => void; at: number }

async function inspect(paths: string[]): Promise<FoundFile[]> {
  const files: FoundFile[] = [];
  for (const p of paths) {
    const real = await realpath(p).catch(() => null);
    const s = real ? await stat(real).catch(() => null) : null;
    if (!real || !s) throw new ToolError('NOT_FOUND', '고른 파일을 읽지 못했어요. 파일이 있는지 확인하고 다시 골라 주세요.');
    if (!s.isFile()) throw new ToolError('BAD_INPUT', '폴더는 붙일 수 없어요. 파일을 골라 주세요.');
    if (!files.some((f) => f.real === real)) files.push({ real, size: s.size });
  }
  checkTotal(files);
  return files;
}

export class FilePicker {
  private picks = new Map<string, Pick>();

  constructor(private open: () => OpenWindow = openWindow, private ms = { wait: WAIT_MS, close: CLOSE_MS, keep: KEEP_MS }) {}

  private start(): Pick {
    const win = this.open();
    const pick: Pick = { id: randomBytes(6).toString('hex'), state: { status: 'waiting' }, settled: Promise.resolve(), close: () => {}, at: Date.now() };
    pick.close = (as) => {
      if (pick.state.status === 'waiting') pick.state = { status: as };
      win.close();
    };
    const timer = setTimeout(() => pick.close('closed'), this.ms.close);
    timer.unref();
    pick.settled = win.result
      .then(async (paths): Promise<State> => (paths ? { status: 'picked', files: await inspect(paths) } : { status: 'cancelled' }))
      .catch((error): State => ({ status: 'failed', error }))
      .then((s) => {
        clearTimeout(timer);
        pick.at = Date.now();
        // 우리가 닫은 창은 결과가 어떻게 끝나든 닫힌 것으로 둔다
        if (pick.state.status === 'waiting') pick.state = s;
      });
    this.picks.set(pick.id, pick);
    return pick;
  }

  private find(id: string): Pick {
    for (const [k, p] of this.picks) if (p.state.status !== 'waiting' && Date.now() - p.at > this.ms.keep) this.picks.delete(k);
    const p = this.picks.get(id);
    if (!p) throw new ToolError('NOT_FOUND', '파일을 고른 기록을 찾지 못했어요. 시간이 지났거나 프로그램이 다시 시작됐을 수 있으니 다시 골라 주세요.');
    return p;
  }

  // 창을 열거나, 열려 있는 창을 이어서 기다린다. 창은 한 번에 하나만 연다
  async pick(id?: string) {
    const p = id ? this.find(id) : [...this.picks.values()].find((x) => x.state.status === 'waiting') ?? this.start();
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([p.settled, new Promise<void>((r) => { timer = setTimeout(r, this.ms.wait); })]);
    clearTimeout(timer);
    const s = p.state;
    if (s.status === 'failed') { this.picks.delete(p.id); throw s.error; }
    if (s.status === 'waiting') return { status: s.status, pickId: p.id, note: '사용자가 아직 고르고 있어요. 이 pickId로 다시 부르면 이어서 기다려요. 그만두려면 close를 true로 넣어 창을 닫아요.' };
    if (s.status === 'picked') return { status: s.status, pickId: p.id, files: s.files.map((f) => ({ filename: path.basename(f.real).normalize('NFC'), size: f.size })) };
    this.picks.delete(p.id);
    return s.status === 'cancelled'
      ? { status: s.status, note: '사용자가 창에서 취소했어요. 파일은 붙이지 않아요.' }
      : { status: s.status, note: '5분 동안 고르지 않아 창을 닫았어요. 사용자가 원하면 다시 열어요.' };
  }

  close(id: string) {
    this.find(id).close('cancelled');
    return { status: 'cancelled', note: '파일 선택 창을 닫았어요.' };
  }

  // 고른 파일. 고른 뒤에 옮기거나 지웠을 수 있어 다시 확인한다
  async files(id: string): Promise<FoundFile[]> {
    const s = this.find(id).state;
    if (s.status !== 'picked') throw new ToolError('BAD_INPUT', '아직 파일을 고르지 않았어요. mail_pick_files로 먼저 골라 주세요.');
    return inspect(s.files.map((f) => f.real));
  }
}
