import { z } from 'zod';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { MailService } from './service.js';
import { ok, run, ToolError } from '../util.js';

const folder = z.string().optional().describe('편지함 경로 (기본 INBOX). mail_list_folders의 path');
const uid = z.number().int().positive().describe('mail_search가 준 uid');
const addrs = z.array(z.string()).describe('받는 사람 메일 주소 목록');
const ATTACH_INLINE_MAX = 5 * 1024 * 1024;

const messageShape = {
  to: addrs,
  cc: z.array(z.string()).optional(),
  bcc: z.array(z.string()).optional(),
  subject: z.string().optional().describe('제목 (답장이면 비워도 됨)'),
  text: z.string().describe('메일 내용 (일반 텍스트)'),
  replyTo: z.object({ folder: z.string(), uid: z.number().int().positive() }).optional().describe('답장할 메일'),
};

export function registerMailTools(server: McpServer, mail: MailService, downloadDir: string | null) {
  server.registerTool('mail_list_folders', {
    title: '편지함 목록',
    description: '네이버 메일 편지함 목록과 메일 수 · 안 읽은 수를 돌려준다.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async () => run(async () => ok({ folders: await mail.folders(true) })));

  server.registerTool('mail_search', {
    title: '메일 찾기',
    description: '편지함에서 메일을 찾아 최신순으로 돌려준다. 조건을 비우면 최근 메일. 날짜는 YYYY-MM-DD.',
    inputSchema: {
      folder,
      query: z.string().optional().describe('제목 · 보낸 사람 · 내용 어디든 들어간 말'),
      from: z.string().optional(),
      to: z.string().optional(),
      subject: z.string().optional(),
      since: z.string().optional().describe('이날부터'),
      before: z.string().optional().describe('이날 전까지'),
      unread: z.boolean().optional().describe('안 읽은 메일만'),
      limit: z.number().int().min(1).max(100).optional().describe('최대 개수 (기본 20)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (a) => run(async () => ok(await mail.search({ folder: a.folder ?? 'INBOX', query: a.query, from: a.from, to: a.to, subject: a.subject, since: a.since, before: a.before, unread: a.unread, limit: a.limit ?? 20 }))));

  server.registerTool('mail_read', {
    title: '메일 읽기',
    description: '메일 한 통의 머리글 · 내용 · 첨부 목록을 돌려준다. 읽어도 「읽음」 표시는 바뀌지 않는다.',
    inputSchema: { folder, uid, maxChars: z.number().int().min(200).max(100000).optional().describe('내용 최대 글자 수 (기본 20000)') },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (a) => run(async () => ok(await mail.read(a.folder ?? 'INBOX', a.uid, a.maxChars ?? 20000))));

  server.registerTool('mail_thread', {
    title: '대화 묶음',
    description: '메일 한 통과 같은 대화(답장 · 전달로 이어진 메일)를 받은편지함과 보낸메일함에서 찾아 시간순으로 돌려준다.',
    inputSchema: { folder, uid, limit: z.number().int().min(1).max(100).optional().describe('최대 개수 (기본 30)') },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (a) => run(async () => ok(await mail.thread(a.folder ?? 'INBOX', a.uid, a.limit ?? 30))));

  server.registerTool('mail_get_attachment', {
    title: '첨부 받기',
    description: downloadDir
      ? '첨부 파일을 내려받아 정해 둔 폴더에 저장하고 경로를 돌려준다.'
      : '첨부 파일을 내려받아 돌려준다 (5MB 이하). 더 큰 파일은 NAVER_MCP_DOWNLOAD_DIR을 정해 두면 폴더에 저장한다.',
    inputSchema: { folder, uid, index: z.number().int().min(0).describe('mail_read의 attachments[].index') },
    annotations: { readOnlyHint: !downloadDir, destructiveHint: false, openWorldHint: true },
  }, async (a) => run(async () => {
    const f = await mail.attachment(a.folder ?? 'INBOX', a.uid, a.index);
    if (downloadDir) {
      const safe = path.basename(f.filename).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_') || `attachment-${a.index + 1}`;
      await mkdir(downloadDir, { recursive: true });
      const dest = path.join(downloadDir, `${a.uid}-${safe}`);
      await writeFile(dest, f.content);
      return ok({ saved: true, path: dest, filename: f.filename, contentType: f.contentType, size: f.size });
    }
    if (f.size > ATTACH_INLINE_MAX) throw new ToolError('TOO_LARGE', '5MB가 넘는 첨부야. NAVER_MCP_DOWNLOAD_DIR을 정해 두면 폴더에 저장할 수 있어');
    return {
      content: [
        { type: 'text', text: JSON.stringify({ filename: f.filename, contentType: f.contentType, size: f.size }) },
        { type: 'resource', resource: { uri: `naver-mail://${encodeURIComponent(a.folder ?? 'INBOX')}/${a.uid}/${a.index}`, mimeType: f.contentType || 'application/octet-stream', blob: f.content.toString('base64') } },
      ],
    };
  }));

  server.registerTool('mail_create_draft', {
    title: '초안 만들기',
    description: '메일을 보내지 않고 네이버 메일 임시보관함에 초안으로 저장한다. 사용자가 네이버 메일에서 확인한 뒤 직접 보낸다.',
    inputSchema: messageShape,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async (a) => run(async () => ok(await mail.draft(a))));

  if (mail.allowSend) {
    server.registerTool('mail_send', {
      title: '메일 보내기',
      description: '메일을 바로 보낸다(되돌릴 수 없음). 보내기 전에 받는 사람 · 제목 · 내용을 사용자에게 보여 주고 확인을 받아야 한다. 확실하지 않으면 mail_create_draft를 쓴다.',
      inputSchema: messageShape,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    }, async (a) => run(async () => ok(await mail.send(a))));
  }
}
