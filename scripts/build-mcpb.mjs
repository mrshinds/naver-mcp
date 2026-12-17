// 설치 파일(.mcpb) 만들기: 서버와 실행 의존성을 manifest · 아이콘과 함께 포장한다.
//   npm run build:mcpb  →  release/naver-mcp-<판>.mcpb
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const STAGE = path.join(ROOT, 'build', 'mcpb');
const OUT_DIR = path.join(ROOT, 'release');
const OUT = path.join(OUT_DIR, `naver-mcp-${pkg.version}.mcpb`);

rmSync(STAGE, { recursive: true, force: true });
mkdirSync(path.join(STAGE, 'server'), { recursive: true });
mkdirSync(OUT_DIR, { recursive: true });

// 서버(dist)와 실행에 필요한 의존성만 넣는다. 한 파일로 묶으면 zod가 깨져서(esbuild) 묶지 않는다.
const built = spawnSync(process.execPath, [path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.json'], { cwd: ROOT, encoding: 'utf8' });
if (built.status !== 0) { console.error(built.stdout + built.stderr); process.exit(1); }
cpSync(path.join(ROOT, 'dist'), path.join(STAGE, 'server'), { recursive: true });
const runtimePkg = { name: pkg.name, version: pkg.version, type: 'module', private: true, dependencies: pkg.dependencies };
writeFileSync(path.join(STAGE, 'package.json'), JSON.stringify(runtimePkg, null, 2) + '\n');
cpSync(path.join(ROOT, 'package-lock.json'), path.join(STAGE, 'package-lock.json'));
const npm = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts'], { cwd: STAGE, encoding: 'utf8', shell: process.platform === 'win32' });
if (npm.status !== 0) { console.error(npm.stdout + npm.stderr); process.exit(1); }
rmSync(path.join(STAGE, 'package-lock.json'), { force: true });

const manifest = JSON.parse(readFileSync(path.join(ROOT, 'mcpb', 'manifest.json'), 'utf8'));
manifest.version = pkg.version;
writeFileSync(path.join(STAGE, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
cpSync(path.join(ROOT, 'mcpb', 'icon.png'), path.join(STAGE, 'icon.png'));
for (const f of ['LICENSE', 'README.md', 'PRIVACY.md']) cpSync(path.join(ROOT, f), path.join(STAGE, f));

const mcpb = (args) => spawnSync(process.execPath, [path.join(ROOT, 'node_modules', '@anthropic-ai', 'mcpb', 'dist', 'cli', 'cli.js'), ...args], { cwd: ROOT, encoding: 'utf8' });
const v = mcpb(['validate', path.join(STAGE, 'manifest.json')]);
if (v.status !== 0) { console.error(v.stdout + v.stderr); process.exit(1); }
rmSync(OUT, { force: true });
const p = mcpb(['pack', STAGE, OUT]);
if (p.status !== 0) { console.error(p.stdout + p.stderr); process.exit(1); }

const sha = createHash('sha256').update(readFileSync(OUT)).digest('hex');
console.log(`${path.relative(ROOT, OUT)} · ${(statSync(OUT).size / 1024).toFixed(1)}KB · sha256 ${sha}`);
