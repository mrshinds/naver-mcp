// 도구 응답 · 오류 공통.
// 오류문에는 비밀번호 · 메일 내용 · 일정 제목을 넣지 않는다. 바깥 서버의 응답 내용도 그대로 옮기지 않는다.

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export class ToolError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

export function ok(data: unknown, summary?: string): CallToolResult {
  const text = JSON.stringify(data, null, 2);
  return {
    content: [{ type: 'text', text: summary ? `${summary}\n\n${text}` : text }],
    structuredContent: data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : { result: data },
  };
}

export function fail(err: unknown): CallToolResult {
  const e = err instanceof ToolError ? err : new ToolError('INTERNAL', describeUnknown(err));
  return { isError: true, content: [{ type: 'text', text: `[${e.code}] ${e.message}` }] };
}

// 알 수 없는 오류는 종류만 남긴다(메시지에 서버 응답 · 내용이 섞일 수 있어서).
function describeUnknown(err: unknown): string {
  const any = err as { code?: unknown; name?: unknown; responseCode?: unknown; authenticationFailed?: unknown };
  if (any?.authenticationFailed) return '네이버 로그인에 실패했어요. 아이디와 애플리케이션 비밀번호, 메일 환경설정의 IMAP/SMTP 사용 여부를 확인해 주세요.';
  const code = typeof any?.code === 'string' ? any.code : typeof any?.name === 'string' ? any.name : 'Error';
  return `처리하는 중에 오류가 생겼어요 (${code})`;
}

export async function run(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (err) {
    return fail(err);
  }
}

// stdio 서버라 stdout은 프로토콜 전용이다. 진단은 stderr에 짧게, 내용 없이.
export function log(msg: string) {
  process.stderr.write(`[naver-mcp] ${msg}\n`);
}

export const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) + `… (${s.length - max}자 생략)` : s);
