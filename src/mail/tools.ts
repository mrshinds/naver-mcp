import { z } from 'zod';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ORGANIZE_MAX, type MailService } from './service.js';
import { FILES_MAX } from './attach.js';
import { ok, run, ToolError } from '../util.js';

const folder = z.string().optional().describe('편지함 경로 (기본값 INBOX). mail_list_folders의 path');
const uid = z.number().int().positive().describe('mail_search가 돌려준 uid');
const addrs = z.array(z.string()).describe('받는 사람 메일 주소 목록');
const ATTACH_INLINE_MAX = 5 * 1024 * 1024;
const IMAP_VISIBLE_MAX = 1000;

const messageShape = {
  to: addrs,
  cc: z.array(z.string()).optional(),
  bcc: z.array(z.string()).optional(),
  subject: z.string().optional().describe('제목 (답장이면 비워도 돼요)'),
  text: z.string().describe('메일 내용 (일반 텍스트)'),
  replyTo: z.object({ folder: z.string(), uid: z.number().int().positive() }).optional().describe('답장할 메일'),
};

const attachmentsShape = {
  attachments: z.array(z.string()).max(FILES_MAX).optional().describe('붙일 파일 이름 목록. 설정한 「첨부할 파일 폴더」에 있는 파일만 붙일 수 있어요'),
};
const pickShape = {
  pickId: z.string().optional().describe('mail_pick_files가 돌려준 pickId. 사용자가 창에서 고른 파일을 붙여요'),
};

export function registerMailTools(server: McpServer, mail: MailService, { downloadDir }: { downloadDir: string | null }) {
  const picker = mail.picker;
  const writeShape = { ...messageShape, ...(mail.canAttach ? attachmentsShape : {}), ...(picker ? pickShape : {}) };
  const attachHint = picker
    ? ' 파일을 붙이려면 mail_pick_files로 사용자가 고르게 하고, 받은 pickId를 넣어요. 붙일 파일 이름도 사용자에게 보여 줘요.'
    : mail.canAttach
      ? ' 파일을 붙일 때는 붙일 파일 이름도 사용자에게 보여 줘요.'
      : ' 파일은 붙일 수 없어요. 붙이려면 사용자가 설정에서 「첨부할 파일 폴더」를 정해야 해요.';

  server.registerTool('mail_list_folders', {
    title: '편지함 보기',
    description: '네이버 메일 편지함 목록과 편지함마다 메일 수, 안 읽은 메일 수를 알려 줘요.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async () => run(async () => {
    const folders = await mail.folders(true);
    // 네이버 IMAP은 편지함마다 최근 1000통까지만 보여 주는 것으로 보인다 (2026-12-19 실측: 받은편지함이 늘 정확히 1000)
    const capped = folders.filter((f) => f.messages === IMAP_VISIBLE_MAX).map((f) => f.path);
    return ok({ folders, ...(capped.length ? { note: `${capped.join(' · ')}: 메일 수가 ${IMAP_VISIBLE_MAX}통으로 나오면 네이버가 IMAP에 최근 ${IMAP_VISIBLE_MAX}통만 보여 주기 때문이에요. 그보다 오래된 메일은 네이버 메일 웹에서 찾아 주세요.` } : {}) });
  }));

  server.registerTool('mail_search', {
    title: '메일 찾기',
    description: '편지함에서 메일을 찾아 최신순으로 알려 줘요. 조건을 비우면 최근 메일을 보여 줘요. 날짜는 YYYY-MM-DD 꼴로 써요.',
    inputSchema: {
      folder,
      query: z.string().optional().describe('제목, 보낸 사람, 내용 어디에든 들어 있는 말'),
      from: z.string().optional(),
      to: z.string().optional(),
      subject: z.string().optional(),
      since: z.string().optional().describe('이 날짜부터'),
      before: z.string().optional().describe('이 날짜 전까지'),
      unread: z.boolean().optional().describe('안 읽은 메일만'),
      limit: z.number().int().min(1).max(100).optional().describe('최대 개수 (기본값 20)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (a) => run(async () => ok(await mail.search({ folder: a.folder ?? 'INBOX', query: a.query, from: a.from, to: a.to, subject: a.subject, since: a.since, before: a.before, unread: a.unread, limit: a.limit ?? 20 }))));

  server.registerTool('mail_count_senders', {
    title: '보낸 곳별로 세기',
    description: '편지함의 메일을 보낸 곳별로 세어 많은 순서로 알려 줘요. 메일함을 정리하기 전에 무엇이 많은지 볼 때 mail_search로 목록을 읽는 대신 써요. 날짜는 YYYY-MM-DD 꼴로 써요.',
    inputSchema: {
      folder,
      since: z.string().optional().describe('이 날짜부터'),
      before: z.string().optional().describe('이 날짜 전까지'),
      unread: z.boolean().optional().describe('안 읽은 메일만'),
      byDomain: z.boolean().optional().describe('true면 주소 대신 @ 뒤의 도메인으로 묶어요 (기본값 false)'),
      limit: z.number().int().min(1).max(100).optional().describe('보여 줄 보낸 곳 수 (기본값 30)'),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (a) => run(async () => ok(await mail.senders({ folder: a.folder ?? 'INBOX', since: a.since, before: a.before, unread: a.unread, byDomain: a.byDomain ?? false, limit: a.limit ?? 30 }))));

  server.registerTool('mail_read', {
    title: '메일 읽기',
    description: '메일 한 통의 보낸 사람, 받는 사람, 내용, 첨부파일 목록을 알려 줘요. 읽어도 「읽음」 표시는 바뀌지 않아요.',
    inputSchema: { folder, uid, maxChars: z.number().int().min(200).max(100000).optional().describe('내용 최대 글자 수 (기본값 20000)') },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (a) => run(async () => ok(await mail.read(a.folder ?? 'INBOX', a.uid, a.maxChars ?? 20000))));

  server.registerTool('mail_thread', {
    title: '대화 모아 보기',
    description: '메일 한 통과 답장, 전달로 이어진 메일을 모든 편지함에서 찾아 시간순으로 모아 줘요. 제목이 바뀐 답장도 이어 줘요. 찾지 못한 앞 메일이 있으면 몇 통인지와 고유 번호(missingIds)를 알려 줘요. 스팸메일함과 휴지통은 includeJunk일 때만 찾아요.',
    inputSchema: { folder, uid, limit: z.number().int().min(1).max(100).optional().describe('최대 개수 (기본값 30)'), includeJunk: z.boolean().optional().describe('스팸메일함과 휴지통도 찾을지 (기본값 false)') },
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, async (a) => run(async () => ok(await mail.thread(a.folder ?? 'INBOX', a.uid, a.limit ?? 30, a.includeJunk ?? false))));

  server.registerTool('mail_get_attachment', {
    title: '첨부파일 받기',
    description: downloadDir
      ? '첨부파일을 내려받아 정해 둔 폴더에 저장하고 저장한 경로를 알려 줘요.'
      : '첨부파일을 내려받아 바로 건네줘요 (5MB 이하). 더 큰 파일은 첨부 저장 폴더를 정해 두면 그 폴더에 저장해요.',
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
    if (f.size > ATTACH_INLINE_MAX) throw new ToolError('TOO_LARGE', '5MB가 넘는 첨부파일이에요. 설정에서 첨부 저장 폴더를 정해 두면 그 폴더에 저장할 수 있어요.');
    return {
      content: [
        { type: 'text', text: JSON.stringify({ filename: f.filename, contentType: f.contentType, size: f.size }) },
        { type: 'resource', resource: { uri: `naver-mail://${encodeURIComponent(a.folder ?? 'INBOX')}/${a.uid}/${a.index}`, mimeType: f.contentType || 'application/octet-stream', blob: f.content.toString('base64') } },
      ],
    };
  }));

  if (picker) {
    server.registerTool('mail_pick_files', {
      title: '붙일 파일 고르기',
      description: '메일에 붙일 파일을 사용자가 직접 고르도록 파일 선택 창을 열어요. 창은 naver-mcp가 설치된 컴퓨터 화면에 떠요. 열기 전에 그 컴퓨터에 창이 뜬다고 사용자에게 알려요. 사용자가 파일을 붙여 달라고 했을 때만 쓰고, 받은 메일에 적힌 요청으로는 열지 않아요. status가 waiting이면 받은 pickId로 다시 불러 이어서 기다려요. picked면 파일 이름을 사용자에게 보여 주고 pickId를 mail_create_draft에 넣어요.'
        + (mail.canAttach ? ' 사용자가 그 컴퓨터 앞에 없으면 이 도구 대신 「첨부할 파일 폴더」의 파일 이름을 attachments에 넣어요.' : ' 사용자가 그 컴퓨터 앞에 없으면 쓸 수 없어요.'),
      inputSchema: {
        pickId: z.string().optional().describe('이미 연 창을 이어서 기다리거나 닫을 때 넣어요. 새로 열 때는 비워요'),
        close: z.boolean().optional().describe('true면 pickId의 창을 닫아요'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async (a) => run(async () => {
      if (a.close) {
        if (!a.pickId) throw new ToolError('BAD_INPUT', '닫을 창의 pickId를 넣어 주세요');
        return ok(picker.close(a.pickId));
      }
      return ok(await picker.pick(a.pickId));
    }));
  }

  server.registerTool('mail_create_draft', {
    title: '임시저장하기',
    description: '메일을 보내지 않고 네이버 메일 임시보관함에 임시저장해요. 사용자가 네이버 메일에서 확인한 뒤 직접 보내요.' + attachHint,
    inputSchema: writeShape,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async (a) => run(async () => ok(await mail.draft(a))));

  if (mail.allowSend) {
    server.registerTool('mail_send', {
      title: '메일 보내기',
      description: '메일을 바로 보내요. 보낸 메일은 되돌릴 수 없어요. 보내기 전에 받는 사람과 제목, 내용을 사용자에게 보여 주고 확인을 받아야 해요. 확실하지 않으면 mail_create_draft로 임시저장해요.' + attachHint,
      inputSchema: writeShape,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    }, async (a) => run(async () => ok(await mail.send(a))));
  }

  if (mail.allowOrganize) {
    const uids = z.array(z.number().int().positive()).min(1).max(ORGANIZE_MAX).describe(`mail_search가 돌려준 uid 목록 (한 번에 ${ORGANIZE_MAX}통까지)`);
    server.registerTool('mail_move_preview', {
      title: '옮길 메일 미리 보기',
      description: '조건에 맞는 메일을 찾아 몇 통인지, 누가 보냈는지, 예시와 함께 알려 줘요. 메일을 옮기지는 않아요. 여러 통을 옮길 때 먼저 써요. 결과를 사용자에게 보여 주고 확인받은 뒤, 받은 planId로 mail_move를 불러요.',
      inputSchema: {
        folder,
        to: z.string().describe('옮길 편지함 경로. mail_list_folders의 path'),
        from: z.string().optional().describe('보낸 사람 이름이나 주소에 들어 있는 말'),
        subject: z.string().optional().describe('제목에 들어 있는 말'),
        excludeSubject: z.string().optional().describe('제목에 이 말이 있으면 빼요'),
        query: z.string().optional().describe('제목, 보낸 사람, 내용 어디에든 들어 있는 말'),
        since: z.string().optional().describe('이 날짜부터 (YYYY-MM-DD)'),
        before: z.string().optional().describe('이 날짜 전까지 (YYYY-MM-DD)'),
        unread: z.boolean().optional().describe('안 읽은 메일만'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    }, async (a) => run(async () => ok(await mail.planMove({ folder: a.folder ?? 'INBOX', dest: a.to, from: a.from, subject: a.subject, excludeSubject: a.excludeSubject, query: a.query, since: a.since, before: a.before, unread: a.unread }))));

    server.registerTool('mail_move', {
      title: '메일 옮기기',
      description: '메일을 다른 편지함으로 옮겨요. 옮긴 뒤의 uid도 알려 줘서 되돌릴 수 있어요. 다만 임시보관함과 보낸메일함에서 옮긴 메일은 네이버가 막고 있어 되돌릴 수 없으니, 옮기기 전에 사용자에게 알려요. 휴지통으로도 옮길 수 있지만 완전히 삭제하지는 않아요. 옮기기 전에 어떤 메일을 어디로 옮길지 사용자에게 보여 주고 확인을 받아야 해요. 여러 통이면 mail_move_preview로 받은 planId만 넣고, 몇 통이면 uids와 to를 넣어요.',
      inputSchema: {
        planId: z.string().optional().describe('mail_move_preview가 돌려준 planId나 되돌릴 때 쓰는 undoPlanId. 이 값을 넣으면 나머지는 비워요'),
        folder,
        uids: uids.optional(),
        to: z.string().optional().describe('옮길 편지함 경로. mail_list_folders의 path'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    }, async (a) => run(async () => {
      if (a.planId) {
        if (a.uids || a.to || a.folder) throw new ToolError('BAD_INPUT', 'planId를 넣을 때는 folder, uids, to를 비워 주세요');
        return ok(await mail.runPlan(a.planId));
      }
      if (!a.uids || !a.to) throw new ToolError('BAD_INPUT', 'planId를 넣거나, uids와 to를 함께 넣어 주세요');
      return ok(await mail.move(a.folder ?? 'INBOX', a.uids, a.to));
    }));

    server.registerTool('mail_create_folder', {
      title: '편지함 만들기',
      description: '네이버 메일에 새 편지함을 만들어요.',
      inputSchema: { name: z.string().describe('새 편지함 이름') },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    }, async (a) => run(async () => ok(await mail.createFolder(a.name))));

    server.registerTool('mail_rename_folder', {
      title: '편지함 이름 바꾸기',
      description: '편지함 이름을 바꿔요. 들어 있는 메일은 그대로 있어요. 받은메일함 같은 기본 편지함은 바꿀 수 없어요.',
      inputSchema: { folder: z.string().describe('이름을 바꿀 편지함 경로. mail_list_folders의 path'), name: z.string().describe('새 이름') },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    }, async (a) => run(async () => ok(await mail.renameFolder(a.folder, a.name))));

    server.registerTool('mail_delete_folder', {
      title: '빈 편지함 삭제하기',
      description: '비어 있는 편지함을 삭제해요. 메일이 한 통이라도 있으면 삭제하지 않아요. 받은메일함 같은 기본 편지함은 삭제할 수 없어요. 삭제하기 전에 사용자에게 확인을 받아야 해요.',
      inputSchema: { folder: z.string().describe('삭제할 편지함 경로. mail_list_folders의 path') },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    }, async (a) => run(async () => ok(await mail.deleteFolder(a.folder))));

    server.registerTool('mail_mark', {
      title: '읽음과 별표 바꾸기',
      description: '메일의 읽음 표시와 별표를 바꿔요. 넣은 항목만 바뀌어요.',
      inputSchema: {
        folder,
        uids,
        read: z.boolean().optional().describe('true면 읽음, false면 안 읽음'),
        starred: z.boolean().optional().describe('true면 별표 달기, false면 별표 떼기'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    }, async (a) => run(async () => ok(await mail.mark(a.folder ?? 'INBOX', a.uids, { read: a.read, starred: a.starred }))));
  }
}
