// CHANGELOG.md에서 한 버전의 내용만 뽑아 Release 설명으로 쓴다.
//   node scripts/release-notes.mjs 0.4.0
import { readFileSync } from 'node:fs';

const version = process.argv[2];
const lines = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8').split('\n');
const start = lines.findIndex((l) => l.startsWith(`## ${version} `));
if (!version || start < 0) {
  console.error(`CHANGELOG.md에 ${version} 항목이 없습니다.`);
  process.exit(1);
}
const rest = lines.slice(start + 1);
const end = rest.findIndex((l) => /^(## |---)/.test(l));
const body = rest.slice(0, end < 0 ? undefined : end).join('\n').trim();
console.log(`${body}\n\n설치: 아래 \`naver-mcp-${version}.mcpb\`를 내려받아 Claude 데스크톱에서 엽니다.`);
