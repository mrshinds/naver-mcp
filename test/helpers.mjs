// 시험 공용: 가짜 서버를 띄우고 naver-mcp를 stdio로 붙인다. 지어낸 이름 · 주소만 쓴다.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import iconv from 'iconv-lite';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const USER = 'tester';
export const PASS = 'app-password-for-tests';
export const KEYS = { keyId: 'maps-id', key: 'maps-secret', hubId: 'hub-id', hubKey: 'hub-secret' };

// nodeArgs: 운영체제를 흉내 낼 때 먼저 불러올 파일 (test/fakes/as-platform.mjs)
// 시험이 이 컴퓨터의 실제 「자주 가는 곳」을 건드리지 않게 늘 빈 자리를 준다
const PLACES_FILE = path.join(mkdtempSync(path.join(tmpdir(), 'naver-mcp-places-')), 'none', 'places.json');

export async function connect(env, { nodeArgs = [] } = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [...nodeArgs, path.join(ROOT, 'dist/index.js')],
    env: { PATH: process.env.PATH, NAVER_MCP_PLACES_FILE: PLACES_FILE, ...(nodeArgs.length ? {} : { NAVER_MCP_FILE_PICKER: 'off' }), ...env },
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', (d) => { stderr += d; });
  const client = new Client({ name: 'naver-mcp-test', version: '0' });
  await client.connect(transport);
  return {
    client,
    stderr: () => stderr,
    async tools() { return (await client.listTools()).tools.map((t) => t.name).sort(); },
    async call(name, args = {}) {
      const r = await client.callTool({ name, arguments: args });
      const text = r.content?.[0]?.text ?? '';
      let data = null;
      if (!r.isError) { try { data = JSON.parse(text.slice(text.indexOf('{'))); } catch { data = null; } }
      return { isError: !!r.isError, text, data, raw: r };
    },
    close: () => client.close(),
  };
}

export async function composed(opts) {
  return new MailComposer({ textEncoding: 'base64', ...opts }).compile().build();
}

// 옛 방식(ks_c_5601-1987 · EUC-KR) 한글 메일
export function legacyKorean({ subject, body, from = '시험발신 <sender@example.com>', to = 'tester@example.com', messageId = '<legacy-1@example.com>' }) {
  const enc = (s) => `=?ks_c_5601-1987?B?${iconv.encode(s, 'euc-kr').toString('base64')}?=`;
  const fromName = from.replace(/\s*<.*$/, '');
  const fromAddr = from.match(/<([^>]+)>/)[1];
  const head = [
    `From: ${enc(fromName)} <${fromAddr}>`,
    `To: ${to}`,
    `Subject: ${enc(subject)}`,
    `Date: Wed, 16 Dec 2026 09:00:00 +0900`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="ks_c_5601-1987"',
    'Content-Transfer-Encoding: base64',
    '',
    '',
  ].join('\r\n');
  return Buffer.concat([Buffer.from(head, 'latin1'), Buffer.from(iconv.encode(body, 'euc-kr').toString('base64') + '\r\n')]);
}

export const ics = (lines) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//KO', ...lines, 'END:VCALENDAR', ''].join('\r\n');
