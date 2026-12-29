#!/usr/bin/env node
/**
 * Push locally compiled & verified macOS (arm64) and Windows (x64) packages
 * directly to GitHub via an ephemeral orphan staging branch (`release-upload/<tag>`),
 * where `.github/workflows/release-upload.yml` reassembles them on `ubuntu-latest`,
 * verifies every file's SHA-256 checksum bit-for-bit, publishes the official
 * GitHub Release, and immediately deletes the temporary staging branch.
 */
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));

const CHUNK_BYTES = 38 * 1024 * 1024; // 38 MiB (< 50 MB GitHub warning & 100 MB limit)

function parseArgs(argv) {
  let tag = `v${pkg.version}`;
  let remote = '';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--tag' && argv[i + 1]) {
      tag = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--remote' && argv[i + 1]) {
      remote = argv[i + 1];
      i += 1;
    }
  }
  return { tag, remote };
}

function resolveRemoteUrl(explicitRemote) {
  if (explicitRemote) return explicitRemote;
  return execFileSync('git', ['remote', 'get-url', 'origin'], {
    cwd: rootDir,
    encoding: 'utf8',
  }).trim();
}

function assertNoLocalIdentityLeak(text, label) {
  const home = os.homedir();
  const user = os.userInfo().username;
  if (home && text.includes(home)) {
    throw new Error(`Refusing to push ${label}: contains local home directory path.`);
  }
  if (user && user.length >= 3 && text.includes(`/Users/${user}`)) {
    throw new Error(`Refusing to push ${label}: contains local macOS user path.`);
  }
}

function buildReleaseNotes(tag) {
  return [
    `## OneArk（方舟计划） ${tag} · macOS (Apple Silicon) & Windows (x64) 双端正式包`,
    '',
    '本地优先、文档权威源、支持外部 AI Agent 协同演进的个人资产与成长工作台。',
    '',
    '### 📦 下载指南（按系统与用途选择）',
    '',
    '| 操作系统 | 推荐新手 / AI 自动开箱（含安装包 + 5 套协作 Skills + 说明书与提示词库） | 仅桌面客户端（适合老用户覆盖升级） |',
    '|---|---|---|',
    `| **macOS（Apple Silicon M1 / M2 / M3 / M4）** | \`OneArk-macOS-arm64-${tag}-AgentKit.zip\` | \`OneArk-macOS-arm64-${tag}.dmg\` |`,
    `| **Windows 10 / 11（64 位 x64）** | \`OneArk-Windows-x64-${tag}-AgentKit.zip\` | \`OneArk-Windows-x64-${tag}.zip\` |`,
    '',
    '> **推荐开箱方式**：下载对应系统的 `*-AgentKit.zip` 并解压，用任意本地 AI 工具（WorkBuddy / Claude Code / Codex / Cursor 等）打开解压目录，让它阅读 `00-从这里开始-交给Agent即可.md` 与 `AGENTS.md`，即可自动完成软件安装、对话式建库、桌面端挂载与后台定时授权。',
    '',
    `### ✨ 本次更新要点（${tag}）`,
    '',
    '1. **随手记零阻塞极速保存与交互锁细化**：修复大库下随手记保存卡慢与对话框锁死问题（检索索引改为增量同步 + 异步微任务补齐，400 篇大库保存 IPC 实测 `3.75 ms`）；保存期间仅锁定提交按钮，收藏夹外链探活、设置项操作与待办更新全部解耦全局写锁。',
    '2. **大屏自适应阅读版心与内置网页标签稳定性加固**：解锁文件空间与全屏专注阅读在 2K / 4K 大屏下的固定窄版心限制（按视口自适应放大并保持大纲对称居中）；修复网页标签保活时打开设置/二级页空白与双宿主重复挂载问题，增加活跃 `<webview>` LRU 上限。',
    '3. **大库性能、事务并发与跨平台升级兼容加固**：热启动复用既有资产元数据实现未改动文件零重读与零重复写盘；`export-state` 先剥离磁盘正文缓存并 `VACUUM` 瘦身后再校验 100 MB 上限；全仓写事务统一 `BEGIN IMMEDIATE` 并为 CLI 补齐 `busy_timeout`；媒体预览支持 HTTP `Range`（`206 Partial Content`）流式加载；补齐 Windows 路径守卫、Typora / Obsidian 外部编辑器探测、`oneark-cli.cmd` UTF-8 代码页及跨版本升级自动保存 UI 快照备份。',
    '',
    '### 🔐 首次启动提示',
    '',
    '- **macOS**：若首次打开提示“无法验证开发者”，可在终端执行 `xattr -cr /Applications/OneArk.app`（使用 `AgentKit.zip` 内的一键安装脚本会自动清理）。',
    '- **Windows**：解压后双击 `OneArk.exe`（或 `AgentKit.zip` 内的 `一键安装到本机.cmd`）；如遇 SmartScreen 提示，点击「更多信息 → 仍要运行」。',
    '',
    '完整 SHA-256 校验码见下方附件 `SHA256SUMS.txt`。',
    '',
  ].join('\n');
}

function splitAndHashFile(srcPath, assetName, chunksDir) {
  const stat = fs.statSync(srcPath);
  if (!stat.isFile() || stat.size === 0) {
    throw new Error(`Invalid release asset: ${srcPath}`);
  }
  const fd = fs.openSync(srcPath, 'r');
  const hash = crypto.createHash('sha256');
  const parts = [];
  const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
  let offset = 0;
  let partIndex = 0;

  try {
    while (offset < stat.size) {
      const bytesRead = fs.readSync(fd, buffer, 0, CHUNK_BYTES, offset);
      if (bytesRead <= 0) break;
      const slice = buffer.subarray(0, bytesRead);
      hash.update(slice);
      const partName = `${assetName}.part-${String(partIndex).padStart(3, '0')}`;
      fs.writeFileSync(path.join(chunksDir, partName), slice);
      parts.push(partName);
      offset += bytesRead;
      partIndex += 1;
    }
  } finally {
    fs.closeSync(fd);
  }

  return {
    name: assetName,
    size: stat.size,
    sha256: hash.digest('hex'),
    parts,
  };
}

function main() {
  const { tag, remote } = parseArgs(process.argv.slice(2));
  if (!/^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(tag)) {
    throw new Error(`Expected tag like v0.4.1, got: ${tag}`);
  }

  const remoteUrl = resolveRemoteUrl(remote);
  const workflowSrc = path.join(rootDir, '.github/workflows/release-upload.yml');
  if (!fs.existsSync(workflowSrc)) {
    throw new Error(`Missing workflow file: ${workflowSrc}`);
  }

  const expectedAssets = [
    `OneArk-macOS-arm64-${tag}.dmg`,
    `OneArk-macOS-arm64-${tag}-AgentKit.zip`,
    `OneArk-Windows-x64-${tag}.zip`,
    `OneArk-Windows-x64-${tag}-AgentKit.zip`,
  ];

  for (const name of expectedAssets) {
    const full = path.join(distDir, name);
    if (!fs.existsSync(full)) {
      throw new Error(
        `Missing compiled package ${full}. Run "pnpm run package:macos-kit && pnpm run package:windows-kit" first.`,
      );
    }
  }

  const stageRoot = fs.mkdtempSync(path.join(os.tmpdir(), `oneark-release-push-${tag}-`));
  try {
    const wfDir = path.join(stageRoot, '.github/workflows');
    const payloadDir = path.join(stageRoot, 'payload');
    const chunksDir = path.join(payloadDir, 'chunks');
    fs.mkdirSync(wfDir, { recursive: true });
    fs.mkdirSync(chunksDir, { recursive: true });

    const wfText = fs.readFileSync(workflowSrc, 'utf8');
    assertNoLocalIdentityLeak(wfText, 'release-upload.yml');
    fs.writeFileSync(path.join(wfDir, 'release-upload.yml'), wfText, 'utf8');

    console.log(`[release:push] Splitting & hashing 4 compiled ${tag} packages...`);
    const files = expectedAssets.map((name) => {
      const entry = splitAndHashFile(path.join(distDir, name), name, chunksDir);
      console.log(
        `  - ${entry.name}: ${(entry.size / (1024 * 1024)).toFixed(1)} MiB (${entry.parts.length} parts, sha256=${entry.sha256.slice(0, 12)}...)`,
      );
      return entry;
    });

    const sha256Sums = `${files.map((f) => `${f.sha256}  ${f.name}`).join('\n')}\n`;
    const releaseNotes = buildReleaseNotes(tag);
    const manifest = JSON.stringify(
      {
        tag,
        releaseName: `OneArk ${tag}（macOS Apple Silicon & Windows x64）`,
        generatedAt: new Date().toISOString(),
        files,
      },
      null,
      2,
    );

    assertNoLocalIdentityLeak(sha256Sums, 'SHA256SUMS.txt');
    assertNoLocalIdentityLeak(releaseNotes, 'RELEASE_NOTES.md');
    assertNoLocalIdentityLeak(manifest, 'manifest.json');

    fs.writeFileSync(path.join(payloadDir, 'SHA256SUMS.txt'), sha256Sums, 'utf8');
    fs.writeFileSync(path.join(payloadDir, 'RELEASE_NOTES.md'), releaseNotes, 'utf8');
    fs.writeFileSync(path.join(payloadDir, 'manifest.json'), `${manifest}\n`, 'utf8');

    const git = (...args) =>
      execFileSync('git', args, {
        cwd: stageRoot,
        stdio: 'inherit',
      });

    git('init', '-b', `release-upload/${tag}`);
    git('config', 'user.name', 'OneArk Release Bot');
    git('config', 'user.email', 'noreply@github.com');
    git('add', '.');
    git('commit', '-q', '-m', `chore(release): upload precompiled ${tag} macOS & Windows packages`);

    console.log(`[release:push] Pushing precompiled packages to ${remoteUrl} (release-upload/${tag})...`);
    git('push', '--force', remoteUrl, `HEAD:refs/heads/release-upload/${tag}`);
    console.log(`[release:push] Done! GitHub Actions (ubuntu-latest) is now publishing Release ${tag}.`);
  } finally {
    fs.rmSync(stageRoot, { recursive: true, force: true });
  }
}

main();
