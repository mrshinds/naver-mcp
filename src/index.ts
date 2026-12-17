#!/usr/bin/env node
// naver-mcp — 네이버 메일 · 달력 · 지도를 하나로 묶은 MCP 서버 (stdio)

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createRequire } from 'node:module';
import { loadConfig, type Config } from './config.js';
import { MailService } from './mail/service.js';
import { registerMailTools } from './mail/tools.js';
import { CalendarService, registerCalendarTools } from './calendar/tools.js';
import { MapService } from './map/service.js';
import { registerMapTools } from './map/tools.js';
import { registerDepartureTool } from './combo/departure.js';
import { log } from './util.js';

const pkg = createRequire(import.meta.url)('../package.json') as { version: string };

export function createServer(cfg: Config) {
  const enabled: string[] = [];
  if (cfg.mail) enabled.push(cfg.mail.allowSend ? '메일(보내기 켜짐)' : '메일');
  if (cfg.calendar) enabled.push(cfg.calendar.allowDelete ? '달력(지우기 켜짐)' : '달력');
  if (cfg.maps) enabled.push('지도');
  if (cfg.search) enabled.push('장소 검색');

  const server = new McpServer(
    { name: 'naver-mcp', version: pkg.version },
    {
      instructions: [
        '네이버 메일 · 달력 · 지도 도구다. 시각은 따로 말이 없으면 ' + cfg.timeZone + ' 기준이다.',
        cfg.mail && !cfg.mail.allowSend ? '메일은 보내지 못한다. 보낼 메일은 mail_create_draft로 임시보관함에 넣고 사용자에게 네이버 메일에서 보내라고 알린다.' : '',
        cfg.mail?.allowSend ? 'mail_send는 받는 사람 · 제목 · 본문을 사용자에게 보여 주고 확인받은 뒤에만 쓴다.' : '',
        cfg.calendar ? '일정을 고치거나 지우기 전에 calendar_get_event로 읽고 그 etag를 넘긴다.' : '',
        !enabled.length ? '켜진 기능이 없다. README의 환경 변수를 설정해야 한다.' : '',
      ].filter(Boolean).join('\n'),
    },
  );

  let mail: MailService | null = null;
  let cal: CalendarService | null = null;
  const map = new MapService(cfg.maps, cfg.search);

  if (cfg.mail) {
    mail = new MailService(cfg.mail);
    registerMailTools(server, mail, cfg.mail.downloadDir);
  }
  if (cfg.calendar) {
    cal = new CalendarService(cfg.calendar, cfg.timeZone);
    registerCalendarTools(server, cal, cfg.timeZone);
  }
  registerMapTools(server, map);
  if (cal && cfg.maps) registerDepartureTool(server, cal, map, cfg.timeZone, cfg.home);

  // 열쇠가 하나도 없으면 도구도 없다. 빈 목록에 답할 수 있게만 해 둔다.
  if (!enabled.length) {
    server.server.registerCapabilities({ tools: {} });
    server.server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }));
  }

  return { server, enabled };
}

async function main() {
  const cfg = loadConfig();
  const { server, enabled } = createServer(cfg);
  await server.connect(new StdioServerTransport());
  log(`v${pkg.version} 시작 — 켜진 기능: ${enabled.length ? enabled.join(' · ') : '없음 (README의 환경 변수를 확인해 줘)'}`);
}

main().catch((err) => {
  log(`시작 실패 (${(err as { code?: string })?.code || 'error'})`);
  process.exit(1);
});
