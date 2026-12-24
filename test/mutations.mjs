// 변이 시험: 지켜야 할 장치를 일부러 망가뜨린 사본에서 시험이 실패하는지 본다.
//   node test/mutations.mjs
import { cpSync, mkdtempSync, readFileSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ROOT } from './helpers.mjs';

const MUTANTS = [
  {
    name: '1. 보내기 허용 검사를 지운 사본',
    file: 'src/mail/tools.ts',
    from: 'if (mail.allowSend) {',
    to: 'if (true) {',
    alsoFile: 'src/mail/service.ts',
    alsoFrom: "if (!this.cfg.allowSend) throw new ToolError('DISABLED', '메일 보내기가 꺼져 있어요. 설정에서 「메일 바로 보내기 허용」을 켜면 보낼 수 있어요.');",
    alsoTo: '',
    test: 'test/mail.test.mjs',
  },
  {
    name: '2. 고치기에서 If-Match를 뺀 사본',
    file: 'src/calendar/caldav.ts',
    from: "contentType: 'text/calendar; charset=utf-8', headers: { 'If-Match': etag } });",
    to: "contentType: 'text/calendar; charset=utf-8', headers: {} });",
    test: 'test/calendar.test.mjs',
  },
  {
    name: '3. 음력 예외 펼침을 망가뜨린 사본',
    file: 'src/calendar/ics.ts',
    from: 'const ex = byWall.get(k) || byEpoch.get(sMs);',
    to: 'const ex = undefined as any;',
    test: 'test/calendar.test.mjs',
  },
  {
    name: '4. 설치 파일의 빈 설정 칸 처리를 지운 사본',
    file: 'src/config.ts',
    from: "return s && !UNFILLED.test(s) ? s : null;",
    to: 'return s ? s : null;',
    pre: ['scripts/build-mcpb.mjs'],
    test: 'test/mcpb.test.mjs',
  },
  {
    name: '5. 보내기가 서버 응답의 Message-ID를 돌려주는 사본',
    file: 'src/mail/service.ts',
    from: 'return { sent: true, messageId, accepted:',
    to: 'return { sent: true, messageId: info.messageId || null, accepted:',
    test: 'test/mail.test.mjs',
  },
  {
    name: '6. 대화 묶음이 다시 세 편지함만 찾는 사본',
    file: 'src/mail/service.ts',
    from: "const folders = [...new Set([folder, ...pickable.filter((f) => !skip(f)).map((f) => f.path)])];",
    to: "const sentBox = await this.special(c, '\\\\Sent', null); const folders = [...new Set([folder, 'INBOX', ...(sentBox ? [sentBox] : [])])]; void skip;",
    test: 'test/mail.test.mjs',
  },
  {
    name: '7. 연결 점검에 상태 이모지를 되살린 사본',
    file: 'src/check.ts',
    from: "export const STATUS_LABEL: Record<Status, string> = { ok: '정상', off: '꺼짐', warn: '확인 필요', fail: '오류' };",
    to: "export const STATUS_LABEL: Record<Status, string> = { ok: '✅ 정상', off: '⏸ 꺼짐', warn: '⚠️ 확인 필요', fail: '❌ 오류' };",
    test: 'test/writing.test.mjs',
  },
  {
    name: '8. 오류 메시지를 반말로 되돌린 사본',
    file: 'src/mail/service.ts',
    from: "'그 메일을 찾지 못했어요'",
    to: "'그 메일을 찾지 못했어'",
    test: 'test/writing.test.mjs',
  },
  {
    name: '9. 걸리는 시간을 다시 반올림하는 사본',
    file: 'src/map/service.ts',
    from: 'durationMin: Math.ceil(s.duration / 60000)',
    to: 'durationMin: Math.round(s.duration / 60000)',
    test: 'test/combo.test.mjs',
  },
  {
    name: '10. 못 찾은 앞 메일을 알리지 않는 사본',
    file: 'src/mail/service.ts',
    from: '.filter((id) => !have.has(id)) };',
    to: '.filter(() => false) };',
    test: 'test/mail.test.mjs',
  },
  {
    name: '11. 첨부 폴더 검사를 뺀 사본',
    file: 'src/mail/attach.ts',
    from: '  const rel = path.relative(root, target);',
    to: '  if (root) return true;\n  const rel = path.relative(root, target);',
    test: 'test/mail.test.mjs',
  },
  {
    name: '12. 자주 가는 곳을 이름 일부만 같아도 맞추는 사본',
    file: 'src/map/service.ts',
    from: 'placeKey(p.name) === k)',
    to: 'k.includes(placeKey(p.name)))',
    test: 'test/combo.test.mjs',
  },
  {
    name: '13. 메일 정리 허용을 기본 켜짐으로 바꾼 사본',
    file: 'src/config.ts',
    from: 'allowOrganize: on(env.NAVER_MCP_ALLOW_ORGANIZE)',
    to: 'allowOrganize: !off(env.NAVER_MCP_ALLOW_ORGANIZE)',
    test: 'test/tools.test.mjs',
  },
  {
    name: '14. 메일 고유 번호를 소문자로 바꾸는 사본',
    file: 'src/mail/service.ts',
    from: "s.trim().replace(/^<|>$/g, '');",
    to: "s.trim().replace(/^<|>$/g, '').toLowerCase();",
    test: 'test/mail.test.mjs',
  },
  {
    name: '15. 모르는 pickId를 파일 경로로 받아 주는 사본',
    file: 'src/mail/service.ts',
    from: 'await this.picker!.files(m.pickId)',
    to: '[{ real: m.pickId, size: 1 }]',
    test: 'test/pick.test.mjs',
  },
  {
    name: '16. 고르는 동안 답하지 않고 끝까지 기다리는 사본',
    file: 'src/mail/pick.ts',
    from: 'timer = setTimeout(r, this.ms.wait);',
    to: 'timer = setTimeout(r, this.ms.wait * 1000); r;',
    test: 'test/pick.test.mjs',
  },
  {
    name: '17. 메일이 든 편지함도 삭제하는 사본',
    file: 'src/mail/service.ts',
    from: 'if (box.exists !== 0) throw',
    to: 'if (box.exists < 0) throw',
    test: 'test/tidy.test.mjs',
  },
  {
    name: '18. 기본 편지함도 삭제하는 사본',
    file: 'src/mail/tidy.ts',
    from: '  !!f.specialUse || DEFAULT_NAMES.has(nameKey(f.path)) || DEFAULT_NAMES.has(nameKey(f.name));',
    to: '  !f;',
    test: 'test/tidy.test.mjs',
  },
  {
    name: '19. 미리 보기 뒤에 온 메일까지 옮기는 사본',
    file: 'src/mail/service.ts',
    from: "const here = await c.search({ uid: chunk.join(',') }, { uid: true });",
    to: "const here = await c.search({ all: true }, { uid: true }); if (Array.isArray(here)) for (const u of here) if (!chunk.includes(u)) chunk.push(u);",
    test: 'test/tidy.test.mjs',
  },
  {
    name: '20. 네이버 지도가 아닌 주소도 여는 사본',
    file: 'src/map/open.ts',
    from: "if (!/^https:",
    to: "if (false && !/^https:",
    test: 'test/map-more.test.mjs',
  },
  {
    name: '21. 하루 동선에서 이동 시간이 모자라도 괜찮다고 하는 사본',
    file: 'src/combo/day.ts',
    from: "if (gapMin !== null && need > gapMin) {",
    to: "if (gapMin !== null && need > gapMin + 9999) {",
    test: 'test/map-more.test.mjs',
  },
  {
    name: '22. 확인받지 않고 등록한 곳을 삭제하는 사본',
    file: 'src/map/places.ts',
    from: 'if (!a.confirm) return',
    to: 'if (a.confirm === false) return',
    test: 'test/places.test.mjs',
  },
  {
    name: '23. 네이버가 돌려준 주소와 좌표까지 저장하는 사본',
    file: 'src/map/places.ts',
    from: 'places.map(({ name, address }) => ({ name, address }))',
    to: 'places.map((p) => ({ ...p, lat: 37.5, lng: 127 }))',
    test: 'test/places.test.mjs',
  },
  {
    name: '24. 읽지 못한 파일을 빈 목록으로 보고 덮어쓰는 사본',
    file: 'src/map/places.ts',
    from: 'throw broken(); // 읽지',
    to: 'return []; // 읽지',
    test: 'test/places.test.mjs',
  },
  {
    name: '25. 근무 시간이 아닌 일정도 회사에서 출발시키는 사본',
    file: 'src/combo/origin.ts',
    from: '|| min >= work.endMin',
    to: '|| min < 0',
    test: 'test/places.test.mjs',
  },
];

let bad = 0;
for (const m of MUTANTS) {
  const dir = mkdtempSync(path.join(tmpdir(), 'naver-mcp-mutant-'));
  cpSync(ROOT, dir, { recursive: true, filter: (src) => !/[\\/](node_modules|dist|build|release|\.git)([\\/]|$)/.test(path.relative(ROOT, src) ? '/' + path.relative(ROOT, src) : '') });
  symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  const patch = (f, a, b) => {
    const p = path.join(dir, f);
    const s = readFileSync(p, 'utf8');
    if (!s.includes(a)) throw new Error(`변이 자리를 못 찾음: ${f}`);
    writeFileSync(p, s.replace(a, b));
  };
  patch(m.file, m.from, m.to);
  if (m.alsoFile) patch(m.alsoFile, m.alsoFrom, m.alsoTo);
  const build = spawnSync('npx', ['tsc', '-p', 'tsconfig.json'], { cwd: dir, encoding: 'utf8' });
  if (build.status !== 0) { console.log(`?? ${m.name}: 빌드 실패 — 변이가 잘못됨\n${build.stdout}`); bad++; rmSync(dir, { recursive: true, force: true }); continue; }
  if (m.pre) {
    const pre = spawnSync(process.execPath, m.pre, { cwd: dir, encoding: 'utf8', timeout: 300000 });
    if (pre.status !== 0) { console.log(`?? ${m.name}: 준비 실패\n${pre.stdout}${pre.stderr}`); bad++; rmSync(dir, { recursive: true, force: true }); continue; }
  }
  const t = spawnSync(process.execPath, ['--test', '--test-concurrency=1', m.test], { cwd: dir, encoding: 'utf8', timeout: 300000 });
  const failed = (t.stdout.match(/^# fail (\d+)/m) || [])[1];
  const caught = t.status !== 0 && Number(failed) > 0;
  console.log(`${caught ? 'CAUGHT' : 'MISSED'} ${m.name} — 실패한 시험 ${failed ?? '?'}개`);
  if (!caught) bad++;
  rmSync(dir, { recursive: true, force: true });
}
console.log(bad ? `변이 ${bad}개를 놓침` : `변이 ${MUTANTS.length}개 모두 잡힘`);
process.exit(bad ? 1 : 0);
