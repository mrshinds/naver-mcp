// 네이버 지도를 naver-mcp가 실행되는 컴퓨터의 기본 브라우저로 연다.
// 여는 주소는 이 프로그램이 만든 네이버 지도 주소뿐이다. 바깥에서 받은 주소는 열지 않는다.

import { spawn } from 'node:child_process';
import path from 'node:path';
import { ToolError } from '../util.js';

export const canOpenBrowser = (platform: NodeJS.Platform = process.platform) => platform === 'win32' || platform === 'darwin';

export function openCommand(url: string, platform: NodeJS.Platform = process.platform): { cmd: string; args: string[] } {
  if (!/^https:\/\/map\.naver\.com\/p\/[^\s"<>|^`\\]*$/.test(url)) throw new ToolError('BAD_INPUT', '네이버 지도 주소만 열 수 있어요');
  // 셸을 거치지 않아 주소의 & 같은 글자가 명령으로 읽히지 않는다
  return platform === 'win32'
    ? { cmd: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe'), args: ['url.dll,FileProtocolHandler', url] }
    : { cmd: 'open', args: [url] };
}

export function openInBrowser(url: string): Promise<void> {
  const { cmd, args } = openCommand(url);
  return new Promise((resolve, reject) => {
    const failed = () => reject(new ToolError('OPEN_FAILED', '브라우저를 열지 못했어요. 결과에 있는 링크를 눌러 주세요.'));
    const p = spawn(cmd, args, { stdio: 'ignore', detached: true });
    p.once('error', failed);
    p.once('spawn', () => { p.unref(); resolve(); });
  });
}
