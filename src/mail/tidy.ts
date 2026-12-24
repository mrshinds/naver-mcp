// 메일함 정리에 쓰는 작은 도구: 옮길 메일 목록 기억하기 · 편지함 이름 검사 · 보낸 곳별 세기

import { randomBytes } from 'node:crypto';
import { ToolError } from '../util.js';

// 미리 보기에서 정한 메일만 옮긴다. 그 뒤에 온 메일은 조건에 맞아도 목록에 없으므로 옮기지 않는다
export interface MovePlan { id: string; folder: string; to: string; uids: number[]; uidValidity: string; at: number }

export const PLAN_KEEP_MS = 60 * 60_000;
const PLANS_MAX = 50;

export class MovePlans {
  private plans = new Map<string, MovePlan>();

  constructor(private keepMs = PLAN_KEEP_MS) {}

  add(p: Pick<MovePlan, 'folder' | 'to' | 'uids' | 'uidValidity'>): MovePlan {
    const plan = { ...p, id: randomBytes(6).toString('hex'), at: Date.now() };
    this.plans.set(plan.id, plan);
    while (this.plans.size > PLANS_MAX) this.plans.delete(this.plans.keys().next().value!);
    return plan;
  }

  get(id: string): MovePlan {
    const p = this.plans.get(id);
    if (!p || Date.now() - p.at > this.keepMs) {
      this.plans.delete(id);
      throw new ToolError('NOT_FOUND', '미리 보기 기록을 찾지 못했어요. 시간이 지났거나 프로그램이 다시 시작됐을 수 있으니 mail_move_preview부터 다시 해 주세요.');
    }
    return p;
  }

  drop(id: string) { this.plans.delete(id); }
}

// 네이버 메일이 처음부터 만들어 둔 편지함. 이름을 바꾸거나 삭제하지 않는다
const DEFAULT_NAMES = new Set([
  'inbox', 'sent messages', 'sent', 'drafts', 'junk', 'spam', 'deleted messages', 'trash',
  '받은메일함', '보낸메일함', '임시보관함', '스팸메일함', '휴지통', '내게쓴메일함',
]);
export const nameKey = (s: string) => s.normalize('NFC').trim().toLowerCase();
export const isDefaultFolder = (f: { path: string; name: string; specialUse?: string }) =>
  !!f.specialUse || DEFAULT_NAMES.has(nameKey(f.path)) || DEFAULT_NAMES.has(nameKey(f.name));

export function folderName(raw: string, delimiter: string | undefined): string {
  const name = raw.normalize('NFC').trim();
  if (!name) throw new ToolError('BAD_INPUT', '편지함 이름을 넣어 주세요');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f*%"\\]/.test(name) || (delimiter && name.includes(delimiter))) {
    throw new ToolError('BAD_INPUT', `편지함 이름에 쓸 수 없는 글자가 있어요 (* % " \\${delimiter && delimiter !== '\\' ? ` ${delimiter}` : ''})`);
  }
  return name;
}

export interface Envelope { uid: number; address: string; name: string; subject: string; date: number; unread: boolean; size: number }

export function countSenders(mails: Envelope[], byDomain: boolean) {
  const map = new Map<string, { sender: string; at: number; latest: number; count: number; unread: number; size: number }>();
  for (const m of mails) {
    const address = m.address.toLowerCase();
    const key = byDomain ? address.split('@')[1] || address : address;
    const g = map.get(key) ?? { sender: '', at: -1, latest: 0, count: 0, unread: 0, size: 0 };
    g.count++;
    if (m.unread) g.unread++;
    g.size += m.size;
    // 이름은 바뀔 수 있어 가장 최근 메일의 것을 쓴다
    if (m.uid > g.at) { g.at = m.uid; g.sender = byDomain ? key : m.name ? `${m.name} <${address}>` : address; }
    g.latest = Math.max(g.latest, m.date);
    map.set(key, g);
  }
  return [...map.values()].sort((a, b) => b.count - a.count || b.latest - a.latest);
}
