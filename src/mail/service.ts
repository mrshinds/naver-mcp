// 네이버 메일 (IMAP 읽기 · 초안, SMTP 보내기)
// 한 번 부를 때마다 접속하고 끝나면 닫는다. 열어 둔 접속이 없어서 오래 켜 둬도 끊김 문제가 없다.

import { ImapFlow, type ListResponse, type SearchObject } from 'imapflow';
import { simpleParser, type ParsedMail, type AddressObject } from 'mailparser';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import nodemailer from 'nodemailer';
import { randomUUID } from 'node:crypto';
import type { Config } from '../config.js';
import { ToolError, clip } from '../util.js';

type MailCfg = NonNullable<Config['mail']>;

export interface Folder { path: string; name: string; specialUse: string | null; messages?: number; unseen?: number }

// 대화 묶음에서 기본으로 빼는 편지함 (스팸 · 지운 편지함)
const SKIP_USES = new Set(['\\Junk', '\\Trash']);
const SKIP_NAMES = ['junk', 'spam', 'trash', 'deleted messages', 'deleted', '스팸메일함', '휴지통'];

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

const normId = (s: string) => s.trim().replace(/^<|>$/g, '').toLowerCase();
const idsOf = (s: string | string[] | undefined) => (Array.isArray(s) ? s : String(s || '').split(/\s+/)).map((x) => normId(x)).filter(Boolean);

export class MailService {
  constructor(private cfg: MailCfg) {}

  get allowSend() { return this.cfg.allowSend; }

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

  async search(o: { folder: string; query?: string; from?: string; to?: string; subject?: string; since?: string; before?: string; unread?: boolean; limit: number }) {
    return this.withClient(async (c) => {
      const lock = await c.getMailboxLock(o.folder, { readOnly: true }).catch(() => { throw new ToolError('NOT_FOUND', '그런 편지함이 없어요. mail_list_folders로 편지함 이름을 확인해 주세요.'); });
      try {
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
        const uids = [...found].sort((a, b) => b - a);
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
      const nodes: Node[] = [];
      for (const f of folders) {
        const lock = await c.getMailboxLock(f, { readOnly: true }).catch(() => null);
        if (!lock) continue;
        try {
          const found = subj ? await c.search({ subject: subj }, { uid: true }) : [];
          const uids = (Array.isArray(found) ? found : []).sort((a, b) => b - a).slice(0, 200);
          if (!uids.length) continue;
          for await (const m of c.fetch(uids.join(','), { uid: true, envelope: true, headers: ['references'] }, { uid: true })) {
            const refsHeader = m.headers ? m.headers.toString('utf8').replace(/^references:\s*/i, '').replace(/\r?\n\s+/g, ' ') : '';
            nodes.push({
              folder: f,
              uid: m.uid,
              id: m.envelope?.messageId ? normId(m.envelope.messageId) : null,
              refs: [...idsOf(refsHeader), ...idsOf(m.envelope?.inReplyTo)],
              date: m.envelope?.date ? new Date(m.envelope.date).toISOString() : null,
              from: envAddr(m.envelope?.from),
              subject: m.envelope?.subject || '',
            });
          }
        } finally {
          lock.release();
        }
      }
      // 같은 Message-ID로 이어진 것만 한 대화로 묶는다 (제목만 같은 남의 메일은 빠진다)
      const seed = new Set<string>([...(p.messageId ? [normId(p.messageId)] : []), ...idsOf(p.references as string[] | string | undefined), ...idsOf(p.inReplyTo)]);
      let grew = true;
      const inThread = new Set<Node>();
      while (grew) {
        grew = false;
        for (const n of nodes) {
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
      const have = new Set<string>([...(p.messageId ? [normId(p.messageId)] : []), ...[...inThread].flatMap((n) => (n.id ? [n.id] : []))]);
      const pointed = new Set<string>([...idsOf(p.references as string[] | string | undefined), ...idsOf(p.inReplyTo), ...[...inThread].flatMap((n) => n.refs)]);
      const missing = [...pointed].filter((id) => !have.has(id)).length;
      const seen = new Set<string>();
      const list = [...inThread]
        .filter((n) => { const k = n.id || `${n.folder}:${n.uid}`; if (seen.has(k)) return false; seen.add(k); return true; })
        .sort((a, b) => String(a.date).localeCompare(String(b.date)))
        .slice(-limit)
        .map(({ folder: f, uid: u, date, from, subject }) => ({ folder: f, uid: u, date, from, subject }));
      return {
        subject: subj,
        count: list.length,
        searchedFolders: folders.length,
        messages: list,
        missingEarlier: missing,
        ...(missing ? { note: `이 대화의 앞 메일 ${missing}통은 찾지 못했어요. 최근 1,000통보다 오래됐거나, 삭제됐거나, 제목이 바뀌었을 수 있어요.${includeJunk ? '' : ' 스팸메일함과 휴지통은 찾지 않았어요.'}` } : {}),
      };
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
    });
    return { raw: await mail.compile().build(), subject, extra, messageId };
  }

  async draft(m: Message) {
    return this.withClient(async (c) => {
      const extra = await this.replyHeaders(c, m.replyTo);
      const { raw } = await this.compose(m, extra);
      const drafts = await this.special(c, '\\Drafts', this.cfg.draftsFolder);
      if (!drafts) throw new ToolError('NOT_FOUND', '임시보관함을 찾지 못했어요. NAVER_MCP_DRAFTS_FOLDER에 편지함 이름을 넣어 주세요.');
      const r = await c.append(drafts, raw, ['\\Draft', '\\Seen']);
      return { saved: true, folder: drafts, uid: r && typeof r === 'object' && 'uid' in r ? r.uid ?? null : null };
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
    const { raw, messageId } = await this.compose(m, extra);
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
      return { sent: true, messageId, accepted: info.accepted.length, rejected: info.rejected.length };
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
}
