// 네이버 메일 (IMAP 읽기 · 초안, SMTP 보내기)
// 한 번 부를 때마다 접속하고 끝나면 닫는다. 열어 둔 접속이 없어서 오래 켜 둬도 끊김 문제가 없다.

import { ImapFlow, type ListResponse, type SearchObject } from 'imapflow';
import { simpleParser, type ParsedMail, type AddressObject } from 'mailparser';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import nodemailer from 'nodemailer';
import { randomUUID } from 'node:crypto';
import type { Config } from '../config.js';
import { ToolError, clip } from '../util.js';
import { findInFolder, readFiles, tooLarge, MESSAGE_MAX } from './attach.js';
import { FilePicker } from './pick.js';
import { MovePlans, countSenders, folderName, isDefaultFolder, nameKey, type Envelope } from './tidy.js';

type MailCfg = NonNullable<Config['mail']>;

export interface Folder { path: string; name: string; specialUse: string | null; messages?: number; unseen?: number }

// 대화 묶음에서 기본으로 빼는 편지함 (스팸 · 지운 편지함)
const SKIP_USES = new Set(['\\Junk', '\\Trash']);
const SKIP_NAMES = ['junk', 'spam', 'trash', 'deleted messages', 'deleted', '스팸메일함', '휴지통'];

// 네이버는 임시보관함과 보낸메일함으로 메일을 옮기지 못하게 한다 (2026-12-23 실측). 여기서 꺼낸 메일은 되돌릴 수 없다
const oneWay = (f: ListResponse | undefined) => !!f && (['\\Drafts', '\\Sent'].includes(f.specialUse || '')
  || [...SPECIAL_NAMES['\\Drafts'], ...SPECIAL_NAMES['\\Sent']].includes(f.name.toLowerCase()));

const SPECIAL_NAMES: Record<string, string[]> = {
  '\\Drafts': ['drafts', '임시보관함'],
  '\\Sent': ['sent', 'sent messages', '보낸메일함'],
};

function addrList(a: AddressObject | AddressObject[] | undefined): string[] {
  if (!a) return [];
  const arr = Array.isArray(a) ? a : [a];
  return arr.flatMap((x) => x.value.map((v) => (v.name ? `${v.name} <${v.address ?? ''}>` : v.address ?? '')).filter(Boolean));
}

const envAddr = (list?: { name?: string; address?: string }[]) => (list || []).map((v) => (v.name ? `${v.name} <${v.address ?? ''}>` : v.address ?? '')).filter(Boolean);

export const baseSubject = (s: string) => {
  let x = s.trim();
  for (;;) {
    const y = x.replace(/^\s*(?:re|fw|fwd|답장|회신|전달)\s*(?:\[\d+\])?\s*[:：]\s*/i, '').replace(/^\[(?:re|fw|fwd)\]\s*/i, '');
    if (y === x) break;
    x = y;
  }
  return x.trim();
};

// 고유 번호는 대소문자를 그대로 둔다. 네이버 서버의 헤더 검색이 대소문자를 구분한다 (2026-12-23 실측)
const normId = (s: string) => s.trim().replace(/^<|>$/g, '');
// 대화 찾기에서 헤더 검색에 쓰는 한도
const THREAD_BUDGET_MS = 25000;
const THREAD_IDS_MAX = 20;
export const ORGANIZE_MAX = 50;
// 한 번에 많이 옮길 때: 서버에 나눠 보내는 크기와, 도구 호출이 끊기기 전에 멈추고 답하는 시간
const MOVE_CHUNK = 100;
const MOVE_BUDGET_MS = 40000;
// 네이버 IMAP은 편지함마다 최근 1000통만 보여 준다
const VISIBLE_MAX = 1000;
const NO_FOLDER = '그런 편지함이 없어요. mail_list_folders로 편지함 이름을 확인해 주세요.';

export interface Criteria { query?: string; from?: string; to?: string; subject?: string; since?: string; before?: string; unread?: boolean }

const day = (t: number) => (t ? new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }) : null);
const boxSize = (c: ImapFlow) => (c.mailbox ? c.mailbox.exists : 0);
const validity = (c: ImapFlow) => (c.mailbox ? String(c.mailbox.uidValidity) : '');

const idsOf = (s: string | string[] | undefined) => (Array.isArray(s) ? s : String(s || '').split(/\s+/)).map((x) => normId(x)).filter(Boolean);

export class MailService {
  readonly picker: FilePicker | null;
  private plans = new MovePlans();

  constructor(private cfg: MailCfg) {
    this.picker = cfg.filePicker ? new FilePicker() : null;
  }

  get allowSend() { return this.cfg.allowSend; }
  get allowOrganize() { return this.cfg.allowOrganize; }
  get canAttach() { return !!this.cfg.attachDir; }

  get fromAddress() {
    return this.cfg.user.includes('@') ? this.cfg.user : `${this.cfg.user}@naver.com`;
  }

  private loginMethod: 'LOGIN' | undefined = undefined;

  private newClient() {
    return new ImapFlow({
      host: this.cfg.imap.host,
      port: this.cfg.imap.port,
      secure: this.cfg.imap.secure,
      auth: { user: this.cfg.user, pass: this.cfg.password, ...(this.loginMethod ? { loginMethod: this.loginMethod } : {}) },
      logger: false,
      disableAutoIdle: true,
      connectionTimeout: 20000,
      greetingTimeout: 15000,
      socketTimeout: 60000,
      clientInfo: { name: 'naver-mcp' },
    });
  }

  private async withClient<T>(fn: (c: ImapFlow) => Promise<T>): Promise<T> {
    let client = this.newClient();
    client.on('error', () => { /* 접속 오류는 아래 catch에서 다룬다 */ });
    try {
      try {
        await client.connect();
      } catch (first) {
        // AUTHENTICATE PLAIN이 거절되면 LOGIN 명령으로 한 번 더 해 본다
        if (!(first as { authenticationFailed?: boolean })?.authenticationFailed || this.loginMethod) throw first;
        this.loginMethod = 'LOGIN';
        client = this.newClient();
        client.on('error', () => {});
        try {
          await client.connect();
        } catch (second) {
          this.loginMethod = undefined;
          throw second;
        }
      }
    } catch (err) {
      const e = err as { authenticationFailed?: boolean; code?: string; response?: unknown; responseText?: string; serverResponseCode?: string };
      if (e?.authenticationFailed) {
        // 네이버가 돌려준 문구(비밀번호 · 메일 내용은 없음)를 붙여 원인을 가린다
        const said = serverSaid(e, this.cfg.user, this.cfg.password);
        throw new ToolError('NAVER_AUTH', `네이버 메일 로그인에 실패했어요${said}. 아이디와 애플리케이션 비밀번호, 네이버 메일 환경설정의 「IMAP/SMTP 사용」이 켜져 있는지 확인해 주세요.`);
      }
      throw new ToolError('NAVER_NETWORK', `네이버 메일 서버에 연결하지 못했어요 (${e?.code || 'error'})`);
    }
    try {
      return await fn(client);
    } finally {
      await client.logout().catch(() => client.close());
    }
  }

  async folders(withStatus = false): Promise<Folder[]> {
    return this.withClient(async (c) => {
      const list = await c.list(withStatus ? { statusQuery: { messages: true, unseen: true } } : {});
      return list.map((f: ListResponse) => ({
        path: f.path,
        name: f.name,
        specialUse: f.specialUse || null,
        ...(f.status ? { messages: f.status.messages, unseen: f.status.unseen } : {}),
      }));
    });
  }

  private async special(c: ImapFlow, use: '\\Drafts' | '\\Sent', override: string | null): Promise<string | null> {
    if (override) return override;
    const list = await c.list();
    const bySpecial = list.find((f) => f.specialUse === use);
    if (bySpecial) return bySpecial.path;
    const names = SPECIAL_NAMES[use];
    const byName = list.find((f) => names.includes(f.name.toLowerCase()) || names.includes(f.path.toLowerCase()));
    return byName ? byName.path : null;
  }

  // 지금 열린 편지함에서 조건에 맞는 메일 번호를 최신순으로 찾는다
  private async match(c: ImapFlow, o: Criteria): Promise<number[]> {
    const q: SearchObject = {};
    if (o.from) q.from = o.from;
    if (o.to) q.to = o.to;
    if (o.subject) q.subject = o.subject;
    if (o.since) q.since = o.since;
    if (o.before) q.before = o.before;
    if (o.unread) q.seen = false;
    if (!Object.keys(q).length && !o.query) q.all = true;
    // 네이버 IMAP은 OR 검색에 결과를 주지 않아(2026-12-18 실측) 제목 · 보낸 사람 · 내용을 따로 찾아 합친다
    const found = new Set<number>();
    const variants: SearchObject[] = o.query
      ? [{ ...q, subject: o.query }, { ...q, from: o.query }, { ...q, body: o.query }]
      : [q];
    for (const v of variants) {
      const r = await c.search(v, { uid: true });
      (Array.isArray(r) ? r : []).forEach((u) => found.add(u));
    }
    return [...found].sort((a, b) => b - a);
  }

  private async envelopes(c: ImapFlow, uids: number[]): Promise<Envelope[]> {
    const out: Envelope[] = [];
    if (!uids.length) return out;
    const want = new Set(uids);
    for await (const m of c.fetch(uids.join(','), { uid: true, envelope: true, flags: true, size: true, internalDate: true }, { uid: true })) {
      if (!want.has(m.uid)) continue;
      const from = m.envelope?.from?.[0];
      out.push({
        uid: m.uid,
        address: from?.address || '(보낸 사람 없음)',
        name: from?.name || '',
        subject: m.envelope?.subject || '',
        date: new Date(m.envelope?.date || m.internalDate || 0).getTime(),
        unread: !m.flags?.has('\\Seen'),
        size: m.size || 0,
      });
    }
    return out.sort((a, b) => b.uid - a.uid);
  }

  async search(o: Criteria & { folder: string; limit: number }) {
    return this.withClient(async (c) => {
      const lock = await c.getMailboxLock(o.folder, { readOnly: true }).catch(() => { throw new ToolError('NOT_FOUND', '그런 편지함이 없어요. mail_list_folders로 편지함 이름을 확인해 주세요.'); });
      try {
        const uids = await this.match(c, o);
        const pick = uids.slice(0, o.limit);
        const out: Record<string, unknown>[] = [];
        if (pick.length) {
          for await (const m of c.fetch(pick.join(','), { uid: true, envelope: true, flags: true, size: true, internalDate: true }, { uid: true })) {
            out.push({
              uid: m.uid,
              date: (m.envelope?.date || m.internalDate || null) && new Date(m.envelope?.date || m.internalDate!).toISOString(),
              from: envAddr(m.envelope?.from),
              to: envAddr(m.envelope?.to),
              subject: m.envelope?.subject || '',
              unread: !(m.flags && m.flags.has('\\Seen')),
              size: m.size,
            });
          }
        }
        out.sort((a, b) => (b.uid as number) - (a.uid as number));
        return { folder: o.folder, total: uids.length, messages: out };
      } finally {
        lock.release();
      }
    });
  }

  // 보낸 곳별 메일 수. 메일 목록을 다 읽지 않고도 무엇이 많은지 알 수 있다
  async senders(o: Criteria & { folder: string; byDomain: boolean; limit: number }) {
    return this.withClient(async (c) => {
      const lock = await c.getMailboxLock(o.folder, { readOnly: true }).catch(() => { throw new ToolError('NOT_FOUND', NO_FOLDER); });
      try {
        const mails = await this.envelopes(c, await this.match(c, o));
        const groups = countSenders(mails, o.byDomain);
        const rest = groups.slice(o.limit);
        return {
          folder: o.folder,
          total: mails.length,
          unread: mails.filter((m) => m.unread).length,
          senderCount: groups.length,
          senders: groups.slice(0, o.limit).map((g) => ({ sender: g.sender, count: g.count, unread: g.unread, sizeKB: Math.round(g.size / 1024), latest: day(g.latest) })),
          ...(rest.length ? { others: { senders: rest.length, count: rest.reduce((n, g) => n + g.count, 0) } } : {}),
          ...(boxSize(c) === VISIBLE_MAX ? { note: `네이버가 최근 ${VISIBLE_MAX}통만 보여 줘서 그보다 오래된 메일은 세지 못했어요.` } : {}),
        };
      } finally {
        lock.release();
      }
    });
  }

  private async parsed(c: ImapFlow, folder: string, uid: number): Promise<ParsedMail> {
    const lock = await c.getMailboxLock(folder, { readOnly: true }).catch(() => { throw new ToolError('NOT_FOUND', '그런 편지함이 없어요'); });
    try {
      const m = await c.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
      if (!m || !m.source) throw new ToolError('NOT_FOUND', '그 메일을 찾지 못했어요');
      return await simpleParser(m.source);
    } finally {
      lock.release();
    }
  }

  async read(folder: string, uid: number, maxChars: number) {
    return this.withClient(async (c) => {
      const p = await this.parsed(c, folder, uid);
      const html = typeof p.html === 'string' ? p.html : '';
      const text = p.text || (html ? html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '').replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\n{3,}/g, '\n\n') : '');
      return {
        folder,
        uid,
        messageId: p.messageId || null,
        date: p.date ? p.date.toISOString() : null,
        from: addrList(p.from),
        to: addrList(p.to),
        cc: addrList(p.cc),
        subject: p.subject || '',
        inReplyTo: p.inReplyTo || null,
        text: clip(text.trim(), maxChars),
        attachments: p.attachments.map((a, i) => ({ index: i, filename: a.filename || `attachment-${i + 1}`, contentType: a.contentType, size: a.size })),
      };
    });
  }

  async attachment(folder: string, uid: number, index: number) {
    return this.withClient(async (c) => {
      const p = await this.parsed(c, folder, uid);
      const a = p.attachments[index];
      if (!a) throw new ToolError('NOT_FOUND', '그 번호의 첨부파일이 없어요');
      return { filename: a.filename || `attachment-${index + 1}`, contentType: a.contentType, size: a.size, content: a.content };
    });
  }

  async thread(folder: string, uid: number, limit: number, includeJunk = false) {
    return this.withClient(async (c) => {
      const p = await this.parsed(c, folder, uid);
      const subj = baseSubject(p.subject || '');
      // 고를 수 있는 편지함을 모두 본다. 분류 규칙으로 다른 편지함에 들어간 답장도 잡히게 (2026-12-19 실측)
      // 스팸 · 지운 편지함은 includeJunk일 때만
      const all = await c.list();
      const pickable = all.filter((f) => !(f.flags && f.flags.has('\\Noselect')) && !(f.flags && f.flags.has('\\NonExistent')));
      const skip = (f: ListResponse) => !includeJunk && ((f.specialUse && SKIP_USES.has(f.specialUse)) || SKIP_NAMES.includes(f.name.toLowerCase()) || SKIP_NAMES.includes(f.path.toLowerCase()));
      const folders = [...new Set([folder, ...pickable.filter((f) => !skip(f)).map((f) => f.path)])];

      type Node = { folder: string; uid: number; id: string | null; refs: string[]; date: string | null; from: string[]; subject: string };
      const nodes = new Map<string, Node>();
      const started = Date.now();
      const late = () => Date.now() - started > THREAD_BUDGET_MS;
      let cut = false;

      // 편지함마다 조건들로 찾아 nodes에 더한다
      const collect = async (queries: SearchObject[], budget: boolean) => {
        let added = 0;
        for (const f of folders) {
          if (budget && late()) { cut = true; break; }
          const lock = await c.getMailboxLock(f, { readOnly: true }).catch(() => null);
          if (!lock) continue;
          try {
            const uids = new Set<number>();
            for (const q of queries) {
              if (budget && late()) { cut = true; break; }
              const r = await c.search(q, { uid: true });
              (Array.isArray(r) ? r : []).sort((a, b) => b - a).slice(0, 200).forEach((u) => { if (!nodes.has(`${f}:${u}`)) uids.add(u); });
            }
            if (!uids.size) continue;
            for await (const m of c.fetch([...uids].join(','), { uid: true, envelope: true, headers: ['references'] }, { uid: true })) {
              const refsHeader = m.headers ? m.headers.toString('utf8').replace(/^references:\s*/i, '').replace(/\r?\n\s+/g, ' ') : '';
              nodes.set(`${f}:${m.uid}`, {
                folder: f,
                uid: m.uid,
                id: m.envelope?.messageId ? normId(m.envelope.messageId) : null,
                refs: [...idsOf(refsHeader), ...idsOf(m.envelope?.inReplyTo)],
                date: m.envelope?.date ? new Date(m.envelope.date).toISOString() : null,
                from: envAddr(m.envelope?.from),
                subject: m.envelope?.subject || '',
              });
              added++;
            }
          } finally {
            lock.release();
          }
        }
        return added;
      };

      // 같은 Message-ID로 이어진 것만 한 대화로 묶는다 (제목만 같은 남의 메일은 빠진다)
      const ownId = p.messageId ? normId(p.messageId) : null;
      const ownRefs = [...idsOf(p.references as string[] | string | undefined), ...idsOf(p.inReplyTo)];
      const connect = () => {
        const seed = new Set<string>([...(ownId ? [ownId] : []), ...ownRefs]);
        const inThread = new Set<Node>();
        for (let grew = true; grew;) {
          grew = false;
          for (const n of nodes.values()) {
            if (inThread.has(n)) continue;
            if ((n.id && seed.has(n.id)) || n.refs.some((r) => seed.has(r))) {
              inThread.add(n);
              if (n.id) seed.add(n.id);
              n.refs.forEach((r) => seed.add(r));
              grew = true;
            }
          }
        }
        // 헤더가 가리키는데 찾지 못한 앞 메일. limit으로 잘라 낸 메일은 찾은 것이므로 자르기 전에 센다
        const have = new Set<string>([...(ownId ? [ownId] : []), ...[...inThread].flatMap((n) => (n.id ? [n.id] : []))]);
        const pointed = new Set<string>([...ownRefs, ...[...inThread].flatMap((n) => n.refs)]);
        return { inThread, missing: [...pointed].filter((id) => !have.has(id)) };
      };

      // 1) 제목으로 찾고, 이 메일이나 대화의 첫 메일을 가리키는 답장은 제목이 달라도 헤더로 찾는다
      const pointsTo = (id: string): SearchObject[] => [{ header: { references: id } }, { header: { 'in-reply-to': id } }];
      const root = ownRefs[0] ?? ownId;
      const asked = new Set<string>([root, ownId].filter((x): x is string => !!x));
      await collect([...(subj ? [{ subject: subj }] : []), ...[...asked].flatMap(pointsTo)], false);
      let { inThread, missing } = connect();

      // 2) 그래도 못 찾은 앞 메일은 고유 번호(Message-ID)로 찾는다. 찾은 메일이 더 앞을 가리키면 한 번 더
      const looked = new Set<string>();
      for (let round = 0; round < 3; round++) {
        const ids = missing.filter((id) => !looked.has(id));
        if (!ids.length) break;
        if (ids.length > THREAD_IDS_MAX) cut = true;
        const now = ids.slice(0, THREAD_IDS_MAX);
        now.forEach((id) => looked.add(id));
        if (!(await collect(now.map((id) => ({ header: { 'message-id': id } })), true))) break;
        ({ inThread, missing } = connect());
        // 새로 찾은 첫 메일에 달린 다른 답장도 잇는다
        const first = [...inThread].filter((n) => n.id && !n.refs.length && !asked.has(n.id)).map((n) => n.id as string).slice(0, 3);
        if (first.length) {
          first.forEach((id) => asked.add(id));
          await collect(first.flatMap(pointsTo), true);
          ({ inThread, missing } = connect());
        }
      }

      const seen = new Set<string>();
      const list = [...inThread]
        .filter((n) => { const k = n.id || `${n.folder}:${n.uid}`; if (seen.has(k)) return false; seen.add(k); return true; })
        .sort((a, b) => String(a.date).localeCompare(String(b.date)))
        .slice(-limit)
        .map(({ folder: f, uid: u, date, from, subject }) => ({ folder: f, uid: u, date, from, subject }));
      const count = missing.length;
      const notes = [
        count ? `이 대화의 앞 메일 ${count}통은 찾지 못했어요. 최근 1,000통보다 오래됐거나 삭제됐을 수 있어요.${includeJunk ? '' : ' 스팸메일함과 휴지통은 찾지 않았어요.'}` : '',
        cut ? '찾는 데 오래 걸려 중간에 멈췄어요. 이 대화의 메일이 더 있을 수 있어요.' : '',
      ].filter(Boolean);
      return {
        subject: subj,
        count: list.length,
        searchedFolders: folders.length,
        messages: list,
        missingEarlier: count,
        ...(count ? { missingIds: missing.slice(0, THREAD_IDS_MAX).map((id) => `<${id}>`) } : {}),
        ...(cut ? { stoppedEarly: true } : {}),
        ...(notes.length ? { note: notes.join(' ') } : {}),
      };
    });
  }

  // ── 메일 정리 (「메일 정리 허용」을 켰을 때만) ──

  private mustOrganize() {
    if (!this.cfg.allowOrganize) throw new ToolError('DISABLED', '메일 정리가 꺼져 있어요. 설정에서 「메일 정리 허용」을 켜면 쓸 수 있어요.');
  }

  // 지금 열린 편지함에서 고른 메일의 제목 등을 읽는다
  private async pick(c: ImapFlow, uids: number[]) {
    const found = new Map<number, { uid: number; from: string[]; subject: string; unread: boolean; starred: boolean }>();
    for await (const m of c.fetch(uids.join(','), { uid: true, envelope: true, flags: true }, { uid: true })) {
      if (!uids.includes(m.uid)) continue;
      found.set(m.uid, { uid: m.uid, from: envAddr(m.envelope?.from), subject: m.envelope?.subject || '', unread: !m.flags?.has('\\Seen'), starred: !!m.flags?.has('\\Flagged') });
    }
    return found;
  }

  // 옮길 곳을 확인한다
  private async route(c: ImapFlow, folder: string, to: string) {
    const all = await c.list();
    const dest = all.find((f) => f.path === to && !f.flags?.has('\\Noselect') && !f.flags?.has('\\NonExistent'));
    if (!dest) throw new ToolError('NOT_FOUND', '옮길 편지함이 없어요. mail_list_folders로 편지함 이름을 확인하거나 mail_create_folder로 만들어 주세요.');
    if (folder === to) throw new ToolError('BAD_INPUT', '지금 있는 편지함과 옮길 편지함이 같아요');
    if (oneWay(dest)) throw new ToolError('UNSUPPORTED', '네이버는 임시보관함과 보낸메일함으로 메일을 옮기지 못하게 해요. 다른 편지함을 골라 주세요.');
    return {
      noWayBack: oneWay(all.find((f) => f.path === folder)),
      trash: dest.specialUse === '\\Trash' || ['trash', 'deleted messages', '휴지통'].includes(dest.name.toLowerCase()),
    };
  }

  async move(folder: string, uidList: number[], to: string) {
    this.mustOrganize();
    const uids = [...new Set(uidList)];
    return this.withClient(async (c) => {
      const { noWayBack, trash } = await this.route(c, folder, to);
      const lock = await c.getMailboxLock(folder).catch(() => { throw new ToolError('NOT_FOUND', '그런 편지함이 없어요. mail_list_folders로 편지함 이름을 확인해 주세요.'); });
      try {
        // MOVE가 없으면 라이브러리가 복사한 뒤 지우는 방식으로 바꾼다. 지우는 일이 끼면 되돌릴 수 없어 하지 않는다
        if (!c.capabilities.has('MOVE')) throw new ToolError('UNSUPPORTED', '메일 서버가 옮기기를 지원하지 않아요');
        const found = await this.pick(c, uids);
        if (!found.size) throw new ToolError('NOT_FOUND', '옮길 메일을 찾지 못했어요');
        const r = await c.messageMove([...found.keys()].join(','), to, { uid: true });
        if (!r) throw new ToolError('NAVER_IMAP', '메일을 옮기지 못했어요');
        const moved = [...found.values()].map((m) => ({ uid: m.uid, newUid: r.uidMap?.get(m.uid) ?? null, from: m.from, subject: m.subject }));
        const missing = uids.filter((u) => !found.has(u));
        return {
          moved: moved.length,
          from: folder,
          to,
          messages: moved,
          ...(missing.length ? { notFound: missing } : {}),
          reversible: !noWayBack,
          note: `${noWayBack ? '네이버가 막고 있어 원래 편지함으로는 되돌릴 수 없어요.' : `되돌리려면 folder에 「${to}」, to에 「${folder}」를 넣고 newUid로 다시 옮기면 돼요.`}${trash ? ' 휴지통의 메일은 시간이 지나면 네이버가 지울 수 있어요.' : ''}`,
        };
      } finally {
        lock.release();
      }
    });
  }

  // 조건에 맞는 메일을 찾아 옮길 목록을 정한다. 아직 옮기지 않는다
  async planMove(o: Criteria & { folder: string; dest: string; excludeSubject?: string }) {
    this.mustOrganize();
    if (!o.query && !o.from && !o.to && !o.subject && !o.since && !o.before && !o.unread) {
      throw new ToolError('BAD_INPUT', '조건을 하나는 넣어 주세요 (보낸 사람, 제목, 날짜 등)');
    }
    return this.withClient(async (c) => {
      const { noWayBack, trash } = await this.route(c, o.folder, o.dest);
      const lock = await c.getMailboxLock(o.folder, { readOnly: true }).catch(() => { throw new ToolError('NOT_FOUND', NO_FOLDER); });
      try {
        const found = await this.envelopes(c, await this.match(c, o));
        const skip = o.excludeSubject?.normalize('NFC').toLowerCase();
        const mails = skip ? found.filter((m) => !m.subject.normalize('NFC').toLowerCase().includes(skip)) : found;
        const base = { folder: o.folder, to: o.dest, count: mails.length, ...(skip ? { excluded: found.length - mails.length } : {}) };
        if (!mails.length) return { ...base, note: '조건에 맞는 메일이 없어요.' };
        const groups = countSenders(mails, false);
        const times = mails.map((m) => m.date);
        const plan = this.plans.add({ folder: o.folder, to: o.dest, uids: mails.map((m) => m.uid), uidValidity: validity(c) });
        const show = (m: Envelope) => ({ date: day(m.date), from: m.name || m.address, subject: m.subject });
        return {
          planId: plan.id,
          ...base,
          unread: mails.filter((m) => m.unread).length,
          period: { from: day(Math.min(...times)), to: day(Math.max(...times)) },
          senders: groups.slice(0, 10).map((g) => ({ sender: g.sender, count: g.count })),
          ...(groups.length > 10 ? { otherSenders: groups.length - 10 } : {}),
          examples: [...mails.slice(0, 3), ...mails.slice(3).slice(-2)].map(show),
          reversible: !noWayBack,
          note: ['아직 옮기지 않았어요. 사용자에게 통 수와 보낸 곳, 예시를 보여 주고 확인받은 뒤 이 planId로 mail_move를 불러요.',
            noWayBack ? '네이버가 막고 있어 옮긴 뒤에는 원래 편지함으로 되돌릴 수 없어요.' : '',
            trash ? '휴지통의 메일은 시간이 지나면 네이버가 지울 수 있어요.' : '',
            boxSize(c) === VISIBLE_MAX ? `네이버가 최근 ${VISIBLE_MAX}통만 보여 줘서 더 오래된 메일은 들어 있지 않아요.` : ''].filter(Boolean).join(' '),
        };
      } finally {
        lock.release();
      }
    });
  }

  // 미리 보기에서 정한 목록만 옮긴다. 오래 걸리면 멈추고 남은 수를 알려 준다
  async runPlan(planId: string, budgetMs = MOVE_BUDGET_MS) {
    this.mustOrganize();
    const plan = this.plans.get(planId);
    return this.withClient(async (c) => {
      const { noWayBack, trash } = await this.route(c, plan.folder, plan.to);
      const lock = await c.getMailboxLock(plan.folder).catch(() => { throw new ToolError('NOT_FOUND', NO_FOLDER); });
      try {
        if (!c.capabilities.has('MOVE')) throw new ToolError('UNSUPPORTED', '메일 서버가 옮기기를 지원하지 않아요');
        if (validity(c) !== plan.uidValidity) {
          this.plans.drop(planId);
          throw new ToolError('CONFLICT', '그사이 편지함이 바뀌어 메일 번호가 달라졌어요. mail_move_preview부터 다시 해 주세요.');
        }
        const full = boxSize(c) === VISIBLE_MAX;
        const start = Date.now();
        const back: number[] = [];
        let backValidity = '';
        let moved = 0;
        let missing = 0;
        let broken = false;
        while (plan.uids.length && Date.now() - start < budgetMs) {
          const chunk = plan.uids.slice(0, MOVE_CHUNK);
          // 그사이 사용자가 옮기거나 지운 메일은 건너뛴다
          const here = await c.search({ uid: chunk.join(',') }, { uid: true });
          const still = new Set(Array.isArray(here) ? here : []);
          const now = chunk.filter((u) => still.has(u));
          if (now.length) {
            const r = await c.messageMove(now.join(','), plan.to, { uid: true });
            if (!r) { broken = true; break; }
            moved += now.length;
            for (const u of now) { const n = r.uidMap?.get(u); if (n) back.push(n); }
            if (r.uidValidity) backValidity = String(r.uidValidity);
          }
          missing += chunk.length - now.length;
          plan.uids.splice(0, chunk.length);
        }
        if (broken && !moved) throw new ToolError('NAVER_IMAP', '메일을 옮기지 못했어요');
        const left = plan.uids.length;
        if (!left) this.plans.drop(planId);
        const undo = !noWayBack && back.length === moved && moved && backValidity
          ? this.plans.add({ folder: plan.to, to: plan.folder, uids: back.sort((a, b) => b - a), uidValidity: backValidity }) : null;
        return {
          moved,
          from: plan.folder,
          to: plan.to,
          ...(missing ? { notFound: missing } : {}),
          ...(left ? { remaining: left, planId } : {}),
          reversible: !noWayBack,
          ...(undo ? { undoPlanId: undo.id } : {}),
          note: [left ? (broken ? '옮기다가 네이버가 거절해 멈췄어요.' : '시간이 오래 걸려 잠시 멈췄어요. 같은 planId로 다시 부르면 이어서 옮겨요.') : '',
            noWayBack ? '네이버가 막고 있어 원래 편지함으로는 되돌릴 수 없어요.' : undo ? '되돌리려면 1시간 이내에 undoPlanId를 planId에 넣고 mail_move를 불러요.' : '',
            trash ? '휴지통의 메일은 시간이 지나면 네이버가 지울 수 있어요.' : '',
            full && moved ? `네이버가 최근 ${VISIBLE_MAX}통만 보여 줘서, 옮긴 만큼 더 오래된 메일이 새로 보여요. 조건에 맞는 메일이 더 있는지 미리 보기로 확인할 수 있어요.` : ''].filter(Boolean).join(' '),
        };
      } finally {
        lock.release();
      }
    });
  }

  // ── 편지함 ──

  private async ownFolder(c: ImapFlow, folder: string, verb: string) {
    const all = await c.list();
    const f = all.find((x) => x.path === folder);
    if (!f) throw new ToolError('NOT_FOUND', NO_FOLDER);
    if (isDefaultFolder(f)) throw new ToolError('UNSUPPORTED', `네이버 메일의 기본 편지함은 ${verb} 수 없어요`);
    return { all, f };
  }

  private taken(all: ListResponse[], name: string, except?: string) {
    if (all.some((x) => x.path !== except && nameKey(x.path) === nameKey(name))) throw new ToolError('CONFLICT', '같은 이름의 편지함이 이미 있어요');
  }

  private refused(err: unknown, what: string): never {
    throw new ToolError('NAVER_IMAP', `${what}${serverSaid(err as object, this.cfg.user, this.cfg.password)}`);
  }

  async createFolder(rawName: string) {
    this.mustOrganize();
    return this.withClient(async (c) => {
      const all = await c.list();
      const name = folderName(rawName, all[0]?.delimiter);
      this.taken(all, name);
      await c.mailboxCreate(name).catch((err) => this.refused(err, '편지함을 만들지 못했어요'));
      const made = (await c.list()).find((x) => nameKey(x.path) === nameKey(name));
      if (!made) throw new ToolError('NAVER_IMAP', '편지함을 만들었지만 목록에서 찾지 못했어요. 네이버 메일에서 확인해 주세요.');
      return { created: true, path: made.path };
    });
  }

  async renameFolder(folder: string, rawName: string) {
    this.mustOrganize();
    return this.withClient(async (c) => {
      const { all, f } = await this.ownFolder(c, folder, '이름을 바꿀');
      const name = folderName(rawName, f.delimiter);
      if (all.some((x) => f.delimiter && x.path.startsWith(folder + f.delimiter))) throw new ToolError('UNSUPPORTED', '하위 편지함이 있는 편지함은 네이버 메일에서 바꿔 주세요');
      // 하위 편지함이면 있던 자리를 지킨다
      const next = f.parentPath ? `${f.parentPath}${f.delimiter}${name}` : name;
      if (next === folder) throw new ToolError('BAD_INPUT', '지금 이름과 같아요');
      this.taken(all, next, folder);
      await c.mailboxRename(folder, next).catch((err) => this.refused(err, '편지함 이름을 바꾸지 못했어요'));
      const after = await c.list({ statusQuery: { messages: true } });
      const now = after.find((x) => x.path === next);
      if (!now || after.some((x) => x.path === folder)) throw new ToolError('NAVER_IMAP', '이름을 바꿨는지 확인하지 못했어요. 네이버 메일에서 확인해 주세요.');
      return { renamed: true, from: folder, path: now.path, messages: now.status?.messages ?? null };
    });
  }

  // 편지함을 삭제하면 들어 있는 메일도 영영 사라진다. 그래서 비어 있을 때만 삭제한다
  async deleteFolder(folder: string) {
    this.mustOrganize();
    return this.withClient(async (c) => {
      const { all, f } = await this.ownFolder(c, folder, '삭제할');
      if (all.some((x) => f.delimiter && x.path.startsWith(folder + f.delimiter))) throw new ToolError('NOT_EMPTY', '하위 편지함이 있어 삭제하지 않았어요. 하위 편지함부터 정리해 주세요.');
      const box = await c.mailboxOpen(folder, { readOnly: true }).catch(() => { throw new ToolError('NOT_FOUND', NO_FOLDER); });
      if (box.exists !== 0) throw new ToolError('NOT_EMPTY', `메일이 ${box.exists}통 있어 삭제하지 않았어요. 편지함을 삭제하면 메일도 사라지니, 먼저 다른 편지함이나 휴지통으로 옮겨 주세요.`);
      await c.mailboxDelete(folder).catch((err) => this.refused(err, '편지함을 삭제하지 못했어요'));
      if ((await c.list()).some((x) => x.path === folder)) throw new ToolError('NAVER_IMAP', '편지함이 아직 남아 있어요. 네이버 메일에서 확인해 주세요.');
      return { deleted: true, folder };
    });
  }

  async mark(folder: string, uidList: number[], o: { read?: boolean; starred?: boolean }) {
    this.mustOrganize();
    if (o.read === undefined && o.starred === undefined) throw new ToolError('BAD_INPUT', 'read나 starred 중 하나는 넣어 주세요');
    const uids = [...new Set(uidList)];
    return this.withClient(async (c) => {
      const lock = await c.getMailboxLock(folder).catch(() => { throw new ToolError('NOT_FOUND', '그런 편지함이 없어요. mail_list_folders로 편지함 이름을 확인해 주세요.'); });
      try {
        const found = await this.pick(c, uids);
        if (!found.size) throw new ToolError('NOT_FOUND', '표시를 바꿀 메일을 찾지 못했어요');
        const range = [...found.keys()].join(',');
        const set = async (flag: string, value: boolean | undefined) => {
          if (value === undefined) return;
          const done = value ? await c.messageFlagsAdd(range, [flag], { uid: true }) : await c.messageFlagsRemove(range, [flag], { uid: true });
          if (!done) throw new ToolError('NAVER_IMAP', '메일 표시를 바꾸지 못했어요');
        };
        await set('\\Seen', o.read);
        await set('\\Flagged', o.starred);
        // 서버에 실제로 남은 표시를 다시 읽어 돌려준다
        const after = await this.pick(c, [...found.keys()]);
        const missing = uids.filter((u) => !found.has(u));
        return { changed: after.size, folder, messages: [...after.values()], ...(missing.length ? { notFound: missing } : {}) };
      } finally {
        lock.release();
      }
    });
  }

  private async replyHeaders(c: ImapFlow, reply?: { folder: string; uid: number }) {
    if (!reply) return {};
    const p = await this.parsed(c, reply.folder, reply.uid);
    const refs = [...idsOf(p.references as string[] | string | undefined), ...(p.messageId ? [normId(p.messageId)] : [])];
    return {
      inReplyTo: p.messageId || undefined,
      references: refs.map((r) => `<${r}>`).join(' ') || undefined,
      subject: p.subject ? (/^re\s*:/i.test(p.subject) ? p.subject : `Re: ${p.subject}`) : undefined,
    };
  }

  private async compose(m: Message, extra: { inReplyTo?: string; references?: string; subject?: string }) {
    const subject = m.subject ?? extra.subject;
    if (!subject) throw new ToolError('BAD_INPUT', '제목을 넣어 주세요');
    // Message-ID를 직접 정해 두면 보낸 뒤 돌려주는 값이 실제 메일과 같다 (2026-12-19 실측: 서버 응답 값은 달랐음)
    if (m.pickId && !this.picker) throw new ToolError('DISABLED', '이 컴퓨터에서는 파일 선택 창을 쓸 수 없어요');
    const files = await readFiles([
      ...(m.pickId ? await this.picker!.files(m.pickId) : []),
      ...await findInFolder(this.cfg.attachDir, m.attachments ?? []),
    ]);
    const messageId = `<${randomUUID()}@${this.fromAddress.split('@')[1] || 'naver.com'}>`;
    const mail = new MailComposer({
      messageId,
      from: this.fromAddress,
      to: m.to,
      cc: m.cc,
      bcc: m.bcc,
      subject,
      text: m.text,
      inReplyTo: extra.inReplyTo,
      references: extra.references,
      textEncoding: 'base64',
      attachments: files.map((f) => ({ filename: f.filename, content: f.content })),
    });
    const raw = await mail.compile().build();
    if (raw.length > MESSAGE_MAX) throw tooLarge(raw.length);
    return { raw, messageId, attached: files.length ? { attachments: files.map((f) => ({ filename: f.filename, size: f.size })) } : {} };
  }

  async draft(m: Message) {
    return this.withClient(async (c) => {
      const extra = await this.replyHeaders(c, m.replyTo);
      const { raw, attached } = await this.compose(m, extra);
      const drafts = await this.special(c, '\\Drafts', this.cfg.draftsFolder);
      if (!drafts) throw new ToolError('NOT_FOUND', '임시보관함을 찾지 못했어요. NAVER_MCP_DRAFTS_FOLDER에 편지함 이름을 넣어 주세요.');
      const r = await c.append(drafts, raw, ['\\Draft', '\\Seen']);
      return { saved: true, folder: drafts, uid: r && typeof r === 'object' && 'uid' in r ? r.uid ?? null : null, ...attached };
    });
  }

  // 보내지 않고 SMTP 로그인만 확인한다 (연결 점검용)
  async verifySmtp() {
    const transport = nodemailer.createTransport({
      host: this.cfg.smtp.host,
      port: this.cfg.smtp.port,
      secure: this.cfg.smtp.secure,
      auth: { user: this.cfg.user, pass: this.cfg.password },
      connectionTimeout: 15000,
    });
    try {
      await transport.verify();
    } catch (err) {
      const e = err as { code?: string; responseCode?: number };
      if (e?.code === 'EAUTH') throw new ToolError('NAVER_AUTH', '메일 보내기(SMTP) 로그인에 실패했어요');
      throw new ToolError('SMTP', `메일 보내기 서버에 연결하지 못했어요 (${e?.code || e?.responseCode || 'error'})`);
    } finally {
      transport.close();
    }
  }

  async send(m: Message) {
    if (!this.cfg.allowSend) throw new ToolError('DISABLED', '메일 보내기가 꺼져 있어요. 설정에서 「메일 바로 보내기 허용」을 켜면 보낼 수 있어요.');
    const extra = m.replyTo ? await this.withClient((c) => this.replyHeaders(c, m.replyTo)) : {};
    const { raw, messageId, attached } = await this.compose(m, extra);
    const transport = nodemailer.createTransport({
      host: this.cfg.smtp.host,
      port: this.cfg.smtp.port,
      secure: this.cfg.smtp.secure,
      auth: { user: this.cfg.user, pass: this.cfg.password },
      connectionTimeout: 20000,
    });
    const rcpt = [m.to, m.cc, m.bcc].flat().filter((x): x is string => !!x);
    try {
      const info = await transport.sendMail({ envelope: { from: this.fromAddress, to: rcpt }, raw });
      return { sent: true, messageId, accepted: info.accepted.length, rejected: info.rejected.length, ...attached };
    } catch (err) {
      const e = err as { code?: string; responseCode?: number };
      if (e?.code === 'EAUTH') throw new ToolError('NAVER_AUTH', '네이버 메일(SMTP) 로그인에 실패했어요. 아이디와 애플리케이션 비밀번호, IMAP/SMTP 사용 설정을 확인해 주세요.');
      throw new ToolError('SMTP', `메일을 보내지 못했어요 (${e?.code || e?.responseCode || 'error'})`);
    } finally {
      transport.close();
    }
  }
}

// 서버가 준 실패 문구를 짧게. 혹시 아이디 · 비밀번호가 섞여 있으면 지운다
export function serverSaid(e: { response?: unknown; responseText?: string; serverResponseCode?: string }, user: string, pass: string) {
  const text = typeof e.response === 'string' ? e.response : e.responseText;
  let t = [e.serverResponseCode, text].filter(Boolean).join(' ').replace(/[\r\n]+/g, ' ').trim();
  for (const secret of [pass, user]) if (secret) t = t.split(secret).join('***');
  t = t.slice(0, 120);
  return t ? ` (네이버 답: ${t})` : '';
}

export interface Message {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  text: string;
  replyTo?: { folder: string; uid: number };
  attachments?: string[];
  pickId?: string;
}
