#!/usr/bin/env node
// naver-mcp: 네이버 메일 · 캘린더 · 지도를 하나로 묶은 MCP 서버 (stdio)

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig, type Config } from './config.js';
import { MailService } from './mail/service.js';
import { registerMailTools } from './mail/tools.js';
import { CalendarService, registerCalendarTools } from './calendar/tools.js';
import { MapService } from './map/service.js';
import { registerMapTools } from './map/tools.js';
import { PlaceBook, registerPlaceTools } from './map/places.js';
import { registerDepartureTool } from './combo/departure.js';
import { registerCheckTool, runChecks, formatChecks } from './check.js';
import { registerDayTool } from './combo/day.js';
import { VERSION } from './version.js';
import { log } from './util.js';

export function createServer(cfg: Config) {
  const enabled: string[] = [];
  if (cfg.mail) enabled.push(cfg.mail.allowSend ? '메일(보내기 허용)' : '메일');
  if (cfg.calendar) enabled.push(cfg.calendar.allowDelete ? '캘린더(삭제 허용)' : '캘린더');
  if (cfg.maps) enabled.push('지도');

  const book = new PlaceBook(cfg.placesFile, cfg.places);
  const names = cfg.maps ? book.usable().map((p) => p.name) : [];

  const server = new McpServer(
    { name: 'naver-mcp', version: VERSION },
    {
      instructions: [
        '네이버 메일 · 캘린더 · 지도 도구예요. 시각은 따로 말이 없으면 ' + cfg.timeZone + ' 기준이에요.',
        cfg.mail && !cfg.mail.allowSend ? '메일은 보낼 수 없어요. 보낼 메일은 mail_create_draft로 임시보관함에 임시저장하고, 사용자에게 네이버 메일에서 보내 달라고 알려 주세요.' : '',
        cfg.mail?.allowSend ? 'mail_send는 받는 사람과 제목, 내용을 사용자에게 보여 주고 확인받은 뒤에만 써요.' : '',
        cfg.mail?.allowOrganize ? '메일을 옮기기 전에는 옮길 메일과 편지함을 사용자에게 보여 주고 확인을 받아요. 여러 통은 mail_move_preview로 미리 본 뒤 그 planId로 옮겨요.' : '',
        names.length ? `자주 가는 곳으로 등록된 이름: ${names.join(', ')}. 주소 대신 이 이름을 그대로 넣을 수 있어요.` : '',
        cfg.maps ? '「회사는 어디로 등록해 줘」처럼 말하면 place_save로 등록해요. 상호명만 있는 일정의 주소를 사용자가 알려 주면, 그 이름으로 등록해 둘지 물어봐요.' : '',
        cfg.maps ? '경로를 지도로 보여 달라고 하면 map_open으로 네이버 지도 창을 열고, map_open이 없으면 map_route_links의 링크를 줘요. 가게나 건물 이름만 알고 주소를 모르면 map_search_link로 네이버 지도에서 찾는 링크를 줘요.' : '',
        cfg.calendar ? '일정을 수정하거나 삭제하기 전에 calendar_get_event로 읽고 그 etag를 넘겨요.' : '',
        !enabled.length ? '켜진 기능이 없어요. naver_mcp_check로 무엇을 설정해야 하는지 사용자에게 알려 주세요.' : '',
        '설정이 안 되거나 오류가 나면 naver_mcp_check로 점검해요.',
      ].filter(Boolean).join('\n'),
    },
  );

  let mail: MailService | null = null;
  let cal: CalendarService | null = null;
  const map = new MapService(cfg.maps, () => book.usable(), cfg.car);

  if (cfg.mail) {
    mail = new MailService(cfg.mail);
    registerMailTools(server, mail, { downloadDir: cfg.mail.downloadDir });
  }
  if (cfg.calendar) {
    cal = new CalendarService(cfg.calendar, cfg.timeZone);
    registerCalendarTools(server, cal, cfg.timeZone);
  }
  registerMapTools(server, map, { openBrowser: cfg.openBrowser });
  if (cfg.maps) registerPlaceTools(server, map, book, cfg);
  if (cal && cfg.maps) {
    registerDepartureTool(server, cal, map, cfg.timeZone, cfg);
    registerDayTool(server, cal, map, cfg.timeZone, cfg);
  }

  // 연결 점검은 인증 정보가 없어도 늘 나온다 (무엇을 설정해야 하는지 알려 주는 도구라서)
  registerCheckTool(server, cfg);

  return { server, enabled };
}

const HELP = `naver-mcp ${VERSION}

  naver-mcp           MCP 서버 실행 (stdio)
  naver-mcp setup     설치 마법사: 인증 정보 입력, 연결 점검, Claude Code나 데스크톱에 설정 넣기
  naver-mcp check     지금 환경 변수로 연결 점검
  naver-mcp --version 버전 보기`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === '--version' || cmd === '-v') { process.stdout.write(VERSION + '\n'); return; }
  if (cmd === '--help' || cmd === '-h' || cmd === 'help') { process.stdout.write(HELP + '\n'); return; }
  if (cmd === 'setup') {
    const { runSetup } = await import('./setup.js');
    process.exitCode = await runSetup(rest);
    return;
  }
  if (cmd === 'check') {
    const items = await runChecks(loadConfig());
    process.stdout.write(formatChecks(items) + '\n');
    process.exitCode = items.some((x) => x.status === 'fail') ? 1 : 0;
    return;
  }
  if (cmd) { process.stderr.write(`알 수 없는 명령이에요: ${cmd}\n\n${HELP}\n`); process.exitCode = 2; return; }
  const cfg = loadConfig();
  const { server, enabled } = createServer(cfg);
  await server.connect(new StdioServerTransport());
  log(`v${VERSION} 시작 · 켜진 기능: ${enabled.length ? enabled.join(' · ') : '없음 (naver_mcp_check로 확인해 주세요)'}`);
}

main().catch((err) => {
  log(`시작 실패 (${(err as { code?: string })?.code || 'error'})`);
  process.exit(1);
});
