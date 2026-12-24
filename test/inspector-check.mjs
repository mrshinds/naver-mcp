// MCP Inspector(CLI)로 도구 목록과 호출을 확인한다. 가짜 서버에 붙인다.
//   node test/inspector-check.mjs
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startCalDAV } from './fakes/caldav.mjs';
import { startMaps } from './fakes/maps.mjs';
import { startImap } from './fakes/imap.mjs';
import { calendars } from './fixtures.mjs';
import { ROOT, USER, PASS, KEYS, composed } from './helpers.mjs';

const dav = await startCalDAV({ user: USER, password: PASS, calendars: calendars() });
const maps = await startMaps(KEYS);
const imap = await startImap({ user: USER, password: PASS, mailboxes: [{ name: 'INBOX', messages: [{ raw: await composed({ from: 'a@example.com', to: 'tester@example.com', subject: '가상 메일', text: '본문' }) }] }, { name: '임시보관함', messages: [] }] });

const ENV = {
  NAVER_ID: USER, NAVER_APP_PASSWORD: PASS,
  NAVER_MCP_IMAP_HOST: '127.0.0.1', NAVER_MCP_IMAP_PORT: String(imap.port), NAVER_MCP_IMAP_SECURE: 'false',
  NAVER_MCP_CALDAV_URL: dav.url,
  NAVER_MAPS_CLIENT_ID: KEYS.keyId, NAVER_MAPS_CLIENT_SECRET: KEYS.key, NAVER_MCP_MAPS_BASE: maps.url,
  NAVER_MCP_HOME: '가상시 예시길 22',
  NAVER_MCP_PLACES_FILE: path.join(mkdtempSync(path.join(tmpdir(), 'naver-mcp-places-')), 'places.json'),
};

// 가짜 서버가 같은 프로세스에서 돌아서, 기다리는 동안 이벤트 루프를 막지 않게 비동기로 띄운다
function inspect(env, args) {
  const e = Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  return new Promise((resolve) => {
    const ch = spawn('npx', ['-y', '@modelcontextprotocol/inspector@latest', '--cli', process.execPath, path.join(ROOT, 'dist/index.js'), ...e, ...args]);
    let out = '';
    let err = '';
    ch.stdout.on('data', (d) => { out += d; });
    ch.stderr.on('data', (d) => { err += d; });
    const t = setTimeout(() => ch.kill(), 170000);
    ch.on('close', () => {
      clearTimeout(t);
      try { resolve(JSON.parse(out.slice(out.indexOf('{')))); } catch { resolve({ _raw: out + err }); }
    });
  });
}

let failed = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (!cond) failed++; };

const ver = spawnSync('npx', ['-y', '@modelcontextprotocol/inspector@latest', '-V'], { encoding: 'utf8' }).stdout.trim();
console.log(`inspector ${ver}`);

const none = await inspect({}, ['--method', 'tools/list']);
check('열쇠 없음 → 연결 점검 하나만', Array.isArray(none.tools) && none.tools.length === 1 && none.tools[0].name === 'naver_mcp_check');

const all = await inspect(ENV, ['--method', 'tools/list']);
const names = (all.tools || []).map((t) => t.name);
check('모든 열쇠 → 도구 24개(파일 선택 창 · 지도 창 · 보내기 · 정리 · 지우기 제외)', names.length === 24 && !names.includes('mail_pick_files') && !names.includes("mail_send") && !names.includes("mail_move") && !names.includes('calendar_delete_event'), names.join(' '));

const onlyMaps = await inspect({ NAVER_MAPS_CLIENT_ID: 'a', NAVER_MAPS_CLIENT_SECRET: 'b' }, ['--method', 'tools/list']);
check('지도 열쇠만 → 메일 · 달력 도구 숨음', (onlyMaps.tools || []).length > 0 && (onlyMaps.tools || []).every((t) => !/^(mail|calendar)_|plan_departure/.test(t.name)));

const calls = [
  ['naver_mcp_check', []],
  ['calendar_list', []],
  ['calendar_events', ['--tool-arg', 'start=2026-12-20', '--tool-arg', 'end=2026-12-20']],
  ['mail_search', []],
  ['map_geocode', ['--tool-arg', 'address=가상시 테스트로 1']],
  ['place_save', ['--tool-arg', 'name=회사', '--tool-arg', 'address=가상시 테스트로 1']],
  ['place_list', []],
  ['plan_departure', ['--tool-arg', 'eventId=cal-personal/single.ics', '--tool-arg', 'date=2026-12-20']],
];
for (const [tool, args] of calls) {
  const r = await inspect(ENV, ['--method', 'tools/call', '--tool-name', tool, ...args]);
  const text = r.content?.[0]?.text || r._raw || '';
  check(`호출 ${tool}`, r.isError !== true && !!r.content, text.split('\n')[0].slice(0, 80));
}

await dav.close(); await maps.close(); await imap.close();
console.log(failed ? `FAILED ${failed}` : 'ALL PASS');
process.exit(failed ? 1 : 0);
