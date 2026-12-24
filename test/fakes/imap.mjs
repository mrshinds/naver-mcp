// 가짜 IMAP 서버 (시험 전용 · 지어낸 메일만). imapflow가 쓰는 명령만 최소로 받는다.
import net from 'node:net';
import { simpleParser } from 'mailparser';
import addressparser from 'nodemailer/lib/addressparser/index.js';

// ── 수정 UTF-7 (IMAP 편지함 이름) ──
export function utf7Encode(s) {
  return s.replace(/&/g, '&-').replace(/[^\x20-\x7e]+/g, (run) => {
    const b = Buffer.alloc(run.length * 2);
    for (let i = 0; i < run.length; i++) b.writeUInt16BE(run.charCodeAt(i), i * 2);
    return '&' + b.toString('base64').replace(/=+$/, '').replace(/\//g, ',') + '-';
  });
}
export function utf7Decode(s) {
  return s.replace(/&([^-]*)-/g, (_, b64) => {
    if (!b64) return '&';
    const b = Buffer.from(b64.replace(/,/g, '/'), 'base64');
    let out = '';
    for (let i = 0; i + 1 < b.length; i += 2) out += String.fromCharCode(b.readUInt16BE(i));
    return out;
  });
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const imapDate = (d) => {
  const k = new Date(d.getTime() + 9 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(k.getUTCDate())}-${MON[k.getUTCMonth()]}-${k.getUTCFullYear()} ${p(k.getUTCHours())}:${p(k.getUTCMinutes())}:${p(k.getUTCSeconds())} +0900`;
};
const parseSearchDate = (s) => {
  const m = String(s).match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (!m) return NaN;
  return Date.UTC(+m[3], MON.findIndex((x) => x.toLowerCase() === m[2].toLowerCase()), +m[1]) - 9 * 3600000;
};

function q(v) {
  if (v === null || v === undefined) return 'NIL';
  const s = Buffer.isBuffer(v) ? v : Buffer.from(String(v), 'utf8');
  if (/^[\x20-\x7e]*$/.test(s.toString('latin1')) && !/["\\]/.test(s.toString('latin1')) && s.length < 500) return `"${s.toString('latin1')}"`;
  return { literal: s };
}

function rawHeaders(raw) {
  const i = raw.indexOf('\r\n\r\n');
  const head = (i >= 0 ? raw.subarray(0, i) : raw).toString('latin1').replace(/\r\n[ \t]+/g, ' ');
  const map = new Map();
  for (const line of head.split('\r\n')) {
    const k = line.indexOf(':');
    if (k > 0) {
      const name = line.slice(0, k).trim().toLowerCase();
      if (!map.has(name)) map.set(name, line.slice(k + 1).trim());
    }
  }
  return { map, headText: head };
}

function addrList(v) {
  if (!v) return 'NIL';
  const list = addressparser(v, { flatten: true });
  if (!list.length) return 'NIL';
  return ['(', ...list.map((a) => {
    const [mb, host] = (a.address || '').split('@');
    return ['(', q(a.name || null), ' NIL ', q(mb || null), ' ', q(host || null), ')'];
  }), ')'];
}

function envelope(h) {
  const g = (k) => h.get(k) || null;
  return ['(', q(g('date')), ' ', q(g('subject')), ' ', addrList(g('from')), ' ', addrList(g('sender') || g('from')), ' ', addrList(g('reply-to') || g('from')), ' ', addrList(g('to')), ' ', addrList(g('cc')), ' ', addrList(g('bcc')), ' ', q(g('in-reply-to')), ' ', q(g('message-id')), ')'];
}

// 응답 조각(문자열 · {literal} · 배열)을 Buffer로
function render(parts) {
  const out = [];
  const walk = (p) => {
    if (p === null || p === undefined) return;
    if (Array.isArray(p)) { p.forEach(walk); return; }
    if (typeof p === 'object' && p.literal) { out.push(Buffer.from(`{${p.literal.length}}\r\n`)); out.push(p.literal); return; }
    out.push(Buffer.from(String(p), 'utf8'));
  };
  walk(parts);
  return Buffer.concat(out);
}

// ── 명령 토큰 ──
function tokenize(chunks) {
  // chunks: [string, Buffer(literal), string, ...]
  const toks = [];
  const stack = [toks];
  for (const ch of chunks) {
    if (Buffer.isBuffer(ch)) { stack[stack.length - 1].push(ch); continue; }
    let i = 0;
    const s = ch;
    while (i < s.length) {
      const c = s[i];
      if (c === ' ') { i++; continue; }
      if (c === '(') { const l = []; stack[stack.length - 1].push(l); stack.push(l); i++; continue; }
      if (c === ')') { stack.pop(); i++; continue; }
      if (c === '"') {
        let j = i + 1; let v = '';
        while (j < s.length && s[j] !== '"') { if (s[j] === '\\') j++; v += s[j]; j++; }
        stack[stack.length - 1].push(v); i = j + 1; continue;
      }
      if (c === '{') { const j = s.indexOf('}', i); i = j + 1; continue; } // 리터럴 자리 표시
      let j = i;
      let depth = 0;
      while (j < s.length && (depth > 0 || (s[j] !== ' ' && s[j] !== ')' && s[j] !== '('))) { if (s[j] === '[') depth++; if (s[j] === ']') depth--; j++; }
      stack[stack.length - 1].push(s.slice(i, j)); i = j;
    }
  }
  return toks;
}

const str = (t) => (Buffer.isBuffer(t) ? t.toString('utf8') : String(t));

function inSet(set, n, max) {
  return String(set).split(',').some((r) => {
    const [a, b] = r.split(':');
    const lo = a === '*' ? max : Number(a);
    const hi = b === undefined ? lo : b === '*' ? max : Number(b);
    return n >= Math.min(lo, hi) && n <= Math.max(lo, hi);
  });
}

// denyFolders: 편지함 만들기 · 바꾸기 · 삭제를 서버가 거절하는 경우
export async function startImap({ user, password, mailboxes, move = true, denyFolders = false }) {
  // mailboxes: [{ name, specialUse, messages: [{ raw: Buffer, flags: [], date }] }]
  const boxes = [];
  for (const mb of mailboxes) {
    const box = { name: mb.name, specialUse: mb.specialUse || null, uidNext: 1, messages: [] };
    for (const m of mb.messages || []) await addMessage(box, m.raw, m.flags || [], m.date);
    boxes.push(box);
  }
  const log = [];

  async function addMessage(box, raw, flags, date) {
    const p = await simpleParser(raw);
    const { map } = rawHeaders(raw);
    const msg = {
      uid: box.uidNext++, raw, flags: new Set(flags), date: date ? new Date(date) : p.date || new Date(), headers: map,
      search: { subject: p.subject || '', from: p.from?.text || '', to: p.to?.text || '', cc: p.cc?.text || '', body: p.text || '' },
    };
    box.messages.push(msg);
    return msg;
  }

  function matchCriteria(toks, msg, box) {
    let i = 0;
    const one = () => {
      const t = toks[i++];
      if (Array.isArray(t)) return matchCriteria(t, msg, box);
      const k = str(t).toUpperCase();
      const arg = () => str(toks[i++]);
      const has = (field, v) => msg.search[field].toLowerCase().includes(v.toLowerCase());
      switch (k) {
        case 'ALL': return true;
        case 'SEEN': return msg.flags.has('\\Seen');
        case 'UNSEEN': return !msg.flags.has('\\Seen');
        case 'DELETED': return msg.flags.has('\\Deleted');
        case 'UNDELETED': return !msg.flags.has('\\Deleted');
        case 'FROM': return has('from', arg());
        case 'TO': return has('to', arg());
        case 'CC': return has('cc', arg());
        case 'SUBJECT': return has('subject', arg());
        case 'BODY': return has('body', arg());
        case 'TEXT': { const v = arg(); return ['subject', 'from', 'to', 'body'].some((f) => has(f, v)); }
        case 'SINCE': return msg.date.getTime() >= parseSearchDate(arg());
        case 'BEFORE': return msg.date.getTime() < parseSearchDate(arg());
        case 'ON': { const d = parseSearchDate(arg()); return msg.date.getTime() >= d && msg.date.getTime() < d + 86400000; }
        case 'UID': return inSet(arg(), msg.uid, box.uidNext - 1);
        // 네이버 IMAP처럼 헤더 값의 대소문자를 구분한다 (2026-12-23 실측)
        case 'HEADER': { const f = arg().toLowerCase(); const v = arg(); return String(msg.headers.get(f) || '').includes(v); }
        case 'NOT': return !one();
        // 네이버 IMAP처럼 OR 검색에는 결과를 주지 않는다 (2026-12-18 실측)
        case 'OR': { one(); one(); return false; }
        case 'CHARSET': i++; return true;
        default: return true;
      }
    };
    let ok = true;
    while (i < toks.length) ok = one() && ok;
    return ok;
  }

  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    let chunks = [];
    let need = 0;
    let authed = false;
    let selected = null;
    let readOnly = false;
    const send = (x) => sock.write(Buffer.isBuffer(x) ? x : Buffer.from(x, 'utf8'));
    send(`* OK [CAPABILITY IMAP4rev1 LITERAL+ UIDPLUS ID${move ? ' MOVE' : ''}] fake imap ready\r\n`);

    const handle = async (parts) => {
      const toks = tokenize(parts);
      const tag = str(toks.shift());
      let cmd = str(toks.shift() || '').toUpperCase();
      let uidMode = false;
      if (cmd === 'UID') { uidMode = true; cmd = str(toks.shift()).toUpperCase(); }
      const raw = parts.filter((p) => !Buffer.isBuffer(p)).join(' ');
      log.push(cmd);
      const done = (t = 'OK done') => send(`${tag} ${t}\r\n`);
      try {
        switch (cmd) {
          case 'CAPABILITY': send(`* CAPABILITY IMAP4rev1 LITERAL+ UIDPLUS ID${move ? ' MOVE' : ''}\r\n`); return done();
          case 'NOOP': return done();
          case 'ID': send('* ID NIL\r\n'); return done();
          case 'LOGIN': {
            if (str(toks[0]) === user && str(toks[1]) === password) { authed = true; return done(`OK [CAPABILITY IMAP4rev1 LITERAL+ UIDPLUS ID${move ? ' MOVE' : ''}] logged in`); }
            return done('NO [AUTHENTICATIONFAILED] Invalid credentials');
          }
          case 'LOGOUT': send('* BYE bye\r\n'); done(); sock.end(); return;
        }
        if (!authed) return done('NO login first');
        switch (cmd) {
          case 'LIST': case 'LSUB': {
            if (str(toks[1] ?? '') === '') { send(`* ${cmd} (\\Noselect) "/" ""\r\n`); return done(); }
            for (const b of boxes) send(`* ${cmd} (\\HasNoChildren${b.specialUse ? ' ' + b.specialUse : ''}) "/" "${utf7Encode(b.name)}"\r\n`);
            return done();
          }
          case 'STATUS': {
            const b = boxes.find((x) => x.name === utf7Decode(str(toks[0])));
            if (!b) return done('NO no such mailbox');
            send(`* STATUS "${utf7Encode(b.name)}" (MESSAGES ${b.messages.length} UNSEEN ${b.messages.filter((m) => !m.flags.has('\\Seen')).length} UIDNEXT ${b.uidNext} UIDVALIDITY 1)\r\n`);
            return done();
          }
          case 'SELECT': case 'EXAMINE': {
            const b = boxes.find((x) => x.name === utf7Decode(str(toks[0])));
            if (!b) return done('NO [NONEXISTENT] no such mailbox');
            selected = b; readOnly = cmd === 'EXAMINE';
            send('* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)\r\n');
            send('* OK [PERMANENTFLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft \\*)] ok\r\n');
            send(`* ${b.messages.length} EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY 1] ok\r\n* OK [UIDNEXT ${b.uidNext}] ok\r\n`);
            return done(`OK [${readOnly ? 'READ-ONLY' : 'READ-WRITE'}] ${cmd} completed`);
          }
          case 'CLOSE': case 'UNSELECT': selected = null; return done();
          case 'SUBSCRIBE': case 'UNSUBSCRIBE': return done();
          case 'CREATE': {
            const name = utf7Decode(str(toks[0]));
            if (denyFolders) return done('NO not permitted');
            if (boxes.some((x) => x.name === name)) return done('NO [ALREADYEXISTS] exists');
            boxes.push({ name, specialUse: null, uidNext: 1, messages: [] });
            return done();
          }
          case 'RENAME': {
            const b = boxes.find((x) => x.name === utf7Decode(str(toks[0])));
            if (denyFolders) return done('NO not permitted');
            if (!b) return done('NO [NONEXISTENT] no such mailbox');
            b.name = utf7Decode(str(toks[1]));
            return done();
          }
          // 진짜 서버처럼 메일이 들어 있어도 통째로 지운다
          case 'DELETE': {
            const i = boxes.findIndex((x) => x.name === utf7Decode(str(toks[0])));
            if (denyFolders) return done('NO not permitted');
            if (i < 0) return done('NO [NONEXISTENT] no such mailbox');
            boxes.splice(i, 1);
            return done();
          }
          case 'SEARCH': {
            if (!selected) return done('BAD no mailbox');
            const hits = selected.messages.map((m, i) => ({ m, seq: i + 1 })).filter(({ m }) => matchCriteria(toks, m, selected)).map(({ m, seq }) => (uidMode ? m.uid : seq));
            send(`* SEARCH${hits.length ? ' ' + hits.join(' ') : ''}\r\n`);
            return done();
          }
          case 'FETCH': {
            if (!selected) return done('BAD no mailbox');
            const set = str(toks[0]);
            const max = uidMode ? selected.uidNext - 1 : selected.messages.length;
            const want = {
              uid: uidMode || /\bUID\b/i.test(raw.split(set).slice(1).join(set)),
              flags: /\bFLAGS\b/i.test(raw),
              envelope: /\bENVELOPE\b/i.test(raw),
              size: /RFC822\.SIZE/i.test(raw),
              internal: /INTERNALDATE/i.test(raw),
              body: /BODY(?:\.PEEK)?\[\]/i.test(raw),
              fields: (raw.match(/HEADER\.FIELDS \(([^)]*)\)/i) || [])[1] || null,
            };
            for (const [i, m] of selected.messages.entries()) {
              const seq = i + 1;
              if (!inSet(set, uidMode ? m.uid : seq, max)) continue;
              const items = [];
              if (want.uid) items.push(`UID ${m.uid}`);
              if (want.flags) items.push(`FLAGS (${[...m.flags].join(' ')})`);
              if (want.size) items.push(`RFC822.SIZE ${m.raw.length}`);
              if (want.internal) items.push(`INTERNALDATE "${imapDate(m.date)}"`);
              if (want.envelope) items.push(['ENVELOPE ', envelope(m.headers)]);
              if (want.fields) {
                const names = want.fields.split(/\s+/).map((x) => x.replace(/"/g, '').toLowerCase());
                const lines = names.filter((n) => m.headers.has(n)).map((n) => `${n.replace(/^./, (c) => c.toUpperCase())}: ${m.headers.get(n)}\r\n`).join('') + '\r\n';
                items.push([`BODY[HEADER.FIELDS (${want.fields.toUpperCase()})] `, { literal: Buffer.from(lines, 'latin1') }]);
              }
              if (want.body) items.push(['BODY[] ', { literal: m.raw }]);
              const parts2 = [`* ${seq} FETCH (`];
              items.forEach((it, k) => { if (k) parts2.push(' '); parts2.push(it); });
              parts2.push(')\r\n');
              send(render(parts2));
            }
            return done();
          }
          case 'STORE': {
            if (!selected || readOnly) return done('NO read-only');
            const op = str(toks[1]).toUpperCase();
            const flags = (Array.isArray(toks[2]) ? toks[2] : [toks[2]]).map(str);
            const max = uidMode ? selected.uidNext - 1 : selected.messages.length;
            selected.messages.forEach((m, i) => {
              if (!inSet(str(toks[0]), uidMode ? m.uid : i + 1, max)) return;
              for (const f of flags) { if (op.startsWith('+')) m.flags.add(f); else if (op.startsWith('-')) m.flags.delete(f); }
              if (!op.includes('SILENT')) send(`* ${i + 1} FETCH (UID ${m.uid} FLAGS (${[...m.flags].join(' ')}))\r\n`);
            });
            return done();
          }
          case 'MOVE': {
            if (!move) return done('BAD unknown command');
            if (!selected || readOnly) return done('NO read-only');
            const b = boxes.find((x) => x.name === utf7Decode(str(toks[1])));
            if (!b) return done('NO [TRYCREATE] no such mailbox');
            // 네이버처럼 임시보관함과 보낸메일함으로 옮기는 것은 거절한다 (2026-12-23 실측)
            if (['\\Drafts', '\\Sent'].includes(b.specialUse)) return done('NO cannot move to this mailbox');
            const max = uidMode ? selected.uidNext - 1 : selected.messages.length;
            const hit = selected.messages.filter((m, i) => inSet(str(toks[0]), uidMode ? m.uid : i + 1, max));
            const from = hit.map((m) => m.uid);
            const to = [];
            for (const m of hit) {
              const seq = selected.messages.indexOf(m) + 1;
              selected.messages.splice(seq - 1, 1);
              b.messages.push({ ...m, uid: b.uidNext });
              to.push(b.uidNext++);
            }
            if (hit.length) send(`* OK [COPYUID 1 ${from.join(',')} ${to.join(',')}] moved\r\n`);
            hit.forEach(() => send('* 1 EXPUNGE\r\n'));
            return done();
          }
          case 'APPEND': {
            const b = boxes.find((x) => x.name === utf7Decode(str(toks[0])));
            if (!b) return done('NO [TRYCREATE] no such mailbox');
            const flags = Array.isArray(toks[1]) ? toks[1].map(str) : [];
            const lit = toks.find((t) => Buffer.isBuffer(t));
            const msg = await addMessage(b, lit, flags, new Date());
            return done(`OK [APPENDUID 1 ${msg.uid}] append done`);
          }
          default: return done('BAD unknown command');
        }
      } catch (err) {
        done('BAD ' + String(err.message || err).slice(0, 80));
      }
    };

    let queue = Promise.resolve();
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (need > 0) {
          if (buf.length < need) return;
          chunks.push(buf.subarray(0, need));
          buf = buf.subarray(need);
          need = 0;
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.subarray(0, nl).toString('utf8');
        buf = buf.subarray(nl + 2);
        const lm = line.match(/\{(\d+)(\+)?\}$/);
        chunks.push(line);
        if (lm) {
          need = Number(lm[1]);
          if (!lm[2]) send('+ go ahead\r\n');
          continue;
        }
        const parts = chunks;
        chunks = [];
        queue = queue.then(() => handle(parts));
      }
    });
    sock.on('error', () => {});
  });

  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    port: server.address().port,
    boxes,
    log,
    close: () => new Promise((r) => server.close(r)),
  })));
}
