// 글 규칙 검사 (docs/WRITING.md): 사용자 눈에 닿는 글에 이모지 · 대시 · 쓰지 않는 말 · 반말이 없는지 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.mjs';

const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{2300}-\u{23FF}]/u;
const BANNED = ['달력', '열쇠', '대화 묶음', '위험한 기능', '붙어 보', '간편하게', '스마트하게', '강력한', '손쉽게', '혁신적', '를 통해', '을 통해', '에 대한', '하실 수 있습니다'];
// 문장 끝의 반말 어미 (해요체 · 명사로 끝나는 이름은 통과)
const BANMAL = /(?:했어|있어|없어|됐어|했지|해 줘|줘|해|야|이야|거야|봐|할게|줄게|돼|못했어|않아|빨라|같아|지났어|넘었어|바뀌었어|찾지 못했어|못 했어)$/;

function srcFiles(dir) {
  const out = [];
  for (const n of readdirSync(dir)) {
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) out.push(...srcFiles(p));
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

// 코드 주석은 개발자용이라 뺀다
const stripComments = (s) => s.split('\n').filter((l) => !/^\s*\/\//.test(l)).map((l) => l.replace(/\s\/\/\s.*$/, '')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');

// 한글이 든 문자열 조각만 꺼낸다
function koreanLiterals(code) {
  const out = [];
  const re = /'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`|"((?:[^"\\\n]|\\.)*)"/g;
  let m;
  while ((m = re.exec(code))) {
    const t = m[1] ?? m[2] ?? m[3] ?? '';
    if (/[가-힣]/.test(t)) out.push(t);
  }
  return out;
}

// 사용자가 할 말 예시(「…」) · 코드(`…`, ``` 블록)는 검사에서 뺀다
const stripQuotes = (t) => t.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '').replace(/「[^」]*」/g, '「」');

function sentences(t) {
  return stripQuotes(t)
    .replace(/\$\{[^}]*\}/g, 'X')
    .split(/[.?!\n]|\s\(|\)\s|\)$|\. /)
    .map((x) => x.replace(/[\s:,·)(]+$/g, '').trim())
    .filter((x) => /[가-힣]$/.test(x));
}

function problems(where, text) {
  const out = [];
  const plain = stripQuotes(text);
  if (EMOJI.test(plain)) out.push(`${where}: 이모지`);
  if (plain.includes('—')) out.push(`${where}: 대시(—)`);
  if (/[가-힣]\s*!/.test(plain)) out.push(`${where}: 느낌표`);
  for (const w of BANNED) if (plain.includes(w)) out.push(`${where}: 쓰지 않는 말 「${w}」`);
  for (const s of sentences(text)) if (BANMAL.test(s)) out.push(`${where}: 반말 「${s.slice(-20)}」`);
  return out;
}

test('소스의 사용자 글 — 이모지 · 대시 · 쓰지 않는 말 · 반말 0건', () => {
  const bad = [];
  for (const f of srcFiles(path.join(ROOT, 'src'))) {
    const rel = path.relative(ROOT, f);
    for (const lit of koreanLiterals(stripComments(readFileSync(f, 'utf8')))) bad.push(...problems(rel, lit));
  }
  assert.deepEqual(bad, []);
});

test('설치 화면(manifest) — 같은 규칙', () => {
  const m = JSON.parse(readFileSync(path.join(ROOT, 'mcpb/manifest.json'), 'utf8'));
  const texts = [m.display_name, m.description, m.long_description, ...Object.values(m.user_config).flatMap((u) => [u.title, u.description]), ...(m.tools || []).map((t) => t.description)];
  const bad = texts.filter(Boolean).flatMap((t, i) => problems(`manifest#${i}`, t));
  assert.deepEqual(bad, []);
});

// 문서는 합니다체: 문장이 해요체로 끝나면 걸린다
// 「~하세요」 꼴의 안내는 개발 문서에서도 흔히 쓰므로 허용한다
const HAEYO = /(?<!세)요$/;

test('문서(README · PRIVACY · CHANGELOG · WRITING) — 합니다체 · 같은 금지 규칙', () => {
  const bad = [];
  for (const f of ['README.md', 'PRIVACY.md', 'CHANGELOG.md', 'docs/WRITING.md']) {
    const s = readFileSync(path.join(ROOT, f), 'utf8');
    // 영어 요약 절은 한국어 규칙 밖 · WRITING.md의 「쓰지 않는 말」 표와 목록은 예시라서 뺀다
    // 코드 블록(점검 결과 예시 등)은 화면 문구라서 뺀다 · 줄 번호는 유지
    let ko = s.split(/^## English/m)[0].replace(/```[\s\S]*?```/g, (b) => b.replace(/[^\n]/g, ''));
    if (f.endsWith('WRITING.md')) ko = ko.split(/^## 용어/m)[0] + (ko.split(/^## 표시/m)[1] || '').split(/^## 쓰지 않는 표현/m)[0].replace(/^>.*$/gm, '');
    ko.split('\n').forEach((line, i) => {
      bad.push(...problems(`${f}:${i + 1}`, line));
      for (const st of sentences(line)) if (HAEYO.test(st)) bad.push(`${f}:${i + 1}: 해요체 「${st.slice(-20)}」`);
    });
  }
  assert.deepEqual(bad, []);
});

test('연결 점검 상태 글자 4개', async () => {
  const { STATUS_LABEL, formatChecks } = await import(path.join(ROOT, 'dist/check.js'));
  assert.deepEqual(Object.values(STATUS_LABEL), ['정상', '꺼짐', '확인 필요', '오류']);
  const text = formatChecks([
    { feature: '메일', status: 'ok', detail: '편지함 3개를 읽을 수 있어요' },
    { feature: '메일 보내기', status: 'off', detail: '보낼 메일은 임시보관함에 임시저장해요', fix: '설정에서 켜 주세요.' },
  ]);
  assert.ok(!EMOJI.test(text));
  assert.match(text, /^연결 점검 결과: 켜진 기능은 모두 정상이에요\./);
  const rows = text.split('\n').slice(2);
  // 상태 글자 열이 같은 자리에서 시작한다 (한글 두 칸 기준)
  const col = (row, word) => { const i = row.indexOf(word); return [...row.slice(0, i)].reduce((n, ch) => n + (/[가-힣]/.test(ch) ? 2 : 1), 0); };
  assert.equal(col(rows[0], '정상'), col(rows[1], '꺼짐'));
});
