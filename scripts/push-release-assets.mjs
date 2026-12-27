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
    '1. **统一多标签阅读与内置安全网页引擎**：支持在「文件空间」与「全屏专注阅读」并排打开多份文档、每日晨报与外部参考网页（独立沙箱会话 `persist:oneark-web`，解决绝大多数外部站点 `X-Frame-Options` 拒载问题），支持跨标签前进/后退（`⌘[` / `⌘]`）、网页内一键收藏与复制链接。',
    '2. **全格式链接跳转与 HTML 沙箱桥接**：打通 Markdown 与 HTML/晨报内指向 `.md`、`.html`、`.pdf`、图片、`.txt`、目录及外部网页的所有链接；死链以柔和虚线提示且不误建空文件；支持中英文粘连裸网址与 `mailto:` 识别。',
    '3. **批量导入排序校准、自动免打扰与「✓ 一键已读」**：按文档自身真实创建时间排序（不再被导入先后打乱），左侧目录树统一按文件名自然正序（`01 -> 02 -> 03`）；单次批量导入超 5 份资料默认免打扰不刷屏未读；首页与文件空间新增支持一键撤销的 `✓ 一键已读`。',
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
