// 메일에 붙일 파일 읽기. 이름으로 붙일 때는 사용자가 설정한 폴더 하나에 든 파일만 읽는다. 사용자가 창에서 직접 고른 파일은 pick.ts가 맡는다.
// 받은 메일의 글이 시켜서 다른 파일이 새어 나가는 일을 막는 장치라, 실제 경로로 풀어 폴더 밖이면 거절한다.

import { realpath, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { ToolError } from '../util.js';

export interface MailFile { filename: string; content: Buffer; size: number }
export interface FoundFile { real: string; size: number }

// 네이버 서버가 알리는 한도: SMTP SIZE 39845888 · IMAP APPENDLIMIT 41943040 (2026-12-23 실측). 작은 쪽을 쓴다
export const MESSAGE_MAX = 39845888;
export const FILES_MAX = 20;
// base64(4/3)와 줄바꿈(76자마다 2자)으로 늘어난 크기
const encodedSize = (n: number) => Math.ceil(n / 57) * 78;
export const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)}MB`;

export function tooLarge(size: number): ToolError {
  return new ToolError('TOO_LARGE', `메일이 너무 커요. 보낼 때 크기는 약 ${mb(size)}인데 네이버 메일은 ${mb(MESSAGE_MAX)}까지 받아요. 파일은 보낼 때 원래보다 3분의 1쯤 커져요. 파일을 나누거나 네이버 메일 웹의 대용량 첨부를 써 주세요.`);
}

// 다 읽기 전에 개수와 크기부터 본다
export function checkTotal(files: FoundFile[]) {
  if (files.length > FILES_MAX) throw new ToolError('BAD_INPUT', `첨부파일은 한 번에 ${FILES_MAX}개까지 붙일 수 있어요`);
  const total = files.reduce((n, f) => n + encodedSize(f.size), 0);
  if (total > MESSAGE_MAX) throw tooLarge(total);
}

// root에 들어 있는 경로인지. 점으로 시작하는 폴더와 파일(설정, 키 파일 등)도 붙이지 않는다
export function insideFolder(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  if (!rel || path.isAbsolute(rel)) return false;
  return rel.split(/[\\/]/).every((seg) => !seg.startsWith('.'));
}

async function recentFiles(root: string): Promise<string[]> {
  const out: { name: string; at: number }[] = [];
  for (const e of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!e.isFile() || e.name.startsWith('.')) continue;
    const s = await stat(path.join(root, e.name)).catch(() => null);
    if (s) out.push({ name: e.name, at: s.mtimeMs });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, 20).map((x) => x.name);
}

export async function findInFolder(dir: string | null, names: string[]): Promise<FoundFile[]> {
  if (!names.length) return [];
  if (!dir) throw new ToolError('DISABLED', '파일을 붙이려면 설정에서 「첨부할 파일 폴더」를 정해 주세요.');
  const root = await realpath(dir).catch(() => { throw new ToolError('NOT_FOUND', '「첨부할 파일 폴더」를 찾지 못했어요. 설정에 적힌 폴더가 있는지 확인해 주세요.'); });

  const outside = () => new ToolError('OUTSIDE_FOLDER', '설정한 「첨부할 파일 폴더」에 있는 파일만 붙일 수 있어요. 파일을 그 폴더로 옮긴 뒤 다시 해 주세요.');
  const found: FoundFile[] = [];
  for (const name of names) {
    // 한글 파일 이름은 운영체제에 따라 글자를 풀어 적기도 해서 두 꼴을 모두 찾아본다
    const forms = [...new Set([name, name.normalize('NFC'), name.normalize('NFD')])].map((n) => path.resolve(root, n));
    // 폴더 밖 경로는 파일이 있는지조차 보지 않는다
    if (!name.trim() || !(insideFolder(root, forms[0]) || insideFolder(dir, forms[0]))) throw outside();
    let real: string | null = null;
    for (const f of forms) {
      real = await realpath(f).catch(() => null);
      if (real) break;
    }
    if (!real) {
      const have = await recentFiles(root);
      throw new ToolError('NOT_FOUND', `「첨부할 파일 폴더」에 그런 파일이 없어요.${have.length ? ` 지금 있는 파일: ${have.join(', ')}` : ' 폴더가 비어 있어요.'}`);
    }
    // 바로가기(심볼릭 링크)를 따라간 끝이 폴더 밖일 수 있어 실제 경로로 한 번 더 본다
    if (!insideFolder(root, real)) throw outside();
    const s = await stat(real);
    if (!s.isFile()) throw new ToolError('BAD_INPUT', '폴더는 붙일 수 없어요. 파일 이름을 넣어 주세요.');
    if (!found.some((f) => f.real === real)) found.push({ real, size: s.size });
  }
  return found;
}

export async function readFiles(found: FoundFile[]): Promise<MailFile[]> {
  const files = found.filter((f, i) => found.findIndex((x) => x.real === f.real) === i);
  checkTotal(files);
  const out: MailFile[] = [];
  for (const p of files) {
    const content = await readFile(p.real);
    out.push({ filename: path.basename(p.real).normalize('NFC'), content, size: content.length });
  }
  return out;
}
