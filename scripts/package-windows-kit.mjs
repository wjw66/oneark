import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, 'dist');
const templateDir = path.join(root, 'scripts', 'release-kit');
const arch = process.argv[2] ?? 'x64';
const winZipSrc = path.join(dist, `OneArk-win32-${arch}.zip`);
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const verTag = `v${pkg.version || '0.4.1'}`;
const isWinHost = process.platform === 'win32';

if (!fs.existsSync(winZipSrc)) {
  throw new Error(`Missing dist/OneArk-win32-${arch}.zip — run \`pnpm run package:windows\` first.`);
}

const releaseFolderName = `OneArk-Windows-${arch}-${verTag}`;
const kitDir = path.join(dist, releaseFolderName);
const outZip = path.join(dist, `OneArk-Windows-${arch}-${verTag}-开箱即用包.zip`);
const outAsciiZip = path.join(dist, `OneArk-Windows-${arch}-${verTag}-AgentKit.zip`);
const outVersionedStandaloneZip = path.join(dist, `OneArk-Windows-${arch}-${verTag}.zip`);

fs.rmSync(kitDir, { recursive: true, force: true });
fs.rmSync(outZip, { force: true });
fs.rmSync(outAsciiZip, { force: true });
fs.rmSync(outVersionedStandaloneZip, { force: true });

const dirInstaller = path.join(kitDir, `01-Windows安装包-${arch}`);
const dirSkills = path.join(kitDir, '02-建库与协作Skills');
const dirManuals = path.join(kitDir, '03-系统使用说明书与提示词库');
fs.mkdirSync(dirInstaller, { recursive: true });
fs.mkdirSync(path.join(dirSkills, 'skills'), { recursive: true });
fs.mkdirSync(dirManuals, { recursive: true });

// 1. Windows-tailored 00-从这里开始 & AGENTS.md & CLAUDE.md
const winQuickStart = `# OneArk（方舟计划）· Windows (${arch}) 开箱即用包

> **适用设备**：Windows 10 / Windows 11（64 位 \`${arch}\` 免安装原生构建）  
> **版本基线**：${verTag}（内置完整桌面端 + 多标签阅读与内置网页 + 免 Node 命令行引擎 + 5 套建库与写作 Skills + 全套说明书）

---

## 最省心用法：直接把本文件夹交给你的 AI Agent（1 句话搞定全部）

你**不需要**懂命令行，也**不需要**在电脑上安装 Node.js 或任何开发环境。

解压本压缩包后，用你顺手的本地 AI 工具（如 **WorkBuddy、Claude Code、Codex、Cursor、Antigravity、Windsurf** 等）打开当前解压出来的文件夹，直接复制下面这句话发给它即可：

\`\`\`text
请先完整阅读当前文件夹下的 AGENTS.md，严格按里面的连续流程帮我完成开箱：
1. 自动把 OneArk 解压安装到我的 Windows 本机程序目录（%LOCALAPPDATA%\\Programs\\OneArk）并创建桌面快捷方式；
2. 通过分步对话引导我搭建贴合我习惯的本地个人知识库（或接入我现有的笔记目录），并自动启动 OneArk 挂载它、装好配套的 5 套协作 Skills；
3. 挂载就绪后，请先向我说明“Dream 整理、关键决策留痕与晨报/周复盘自动化提示词机制”有什么意义、能帮我解决什么问题，并询问我是否开启；
4. 在我确认需要后，注意【不要在生成完提示词文档后就直接结束任务】，请继续一气呵成自动跑完所有后置处理（填好真实路径落盘提示词手册、自动开启后台定时授权、并基于我们刚聊到的目标当场实跑出首篇决策记录、首批真实待办与首期晨报点亮工作台）！
\`\`\`

---

## 如果你想自己手动安装（只需 3 步）

1. **第 1 步 · 安装桌面端（二选一）**：
   - **双击一键安装**：打开 \`01-Windows安装包-${arch}/\`，双击 \`一键安装到本机.cmd\`，自动校验并解压至 \`%LOCALAPPDATA%\\Programs\\OneArk\`，同时生成桌面快捷方式；
   - **绿色免安装运行**：直接解压 \`01-Windows安装包-${arch}/OneArk-win32-${arch}.zip\` 到任意目录，双击里面的 \`OneArk.exe\` 即可使用。
2. **第 2 步 · 建立或挂载知识库**：
   - 打开 \`OneArk.exe\`，点击左下角头像 → **「切换 / 挂载正式知识库」** 选择你的笔记文件夹；或参考 [03-系统使用说明书与提示词库/02-Agent写作与自动化提示词大全.md](03-系统使用说明书与提示词库/02-Agent写作与自动化提示词大全.md) 让 AI 对话式建库。
3. **第 3 步 · 日常使用与定时自动化**：
   - 完整功能说明：[03-系统使用说明书与提示词库/01-OneArk系统使用说明书.md](03-系统使用说明书与提示词库/01-OneArk系统使用说明书.md)
   - 复制即用提示词库：[03-系统使用说明书与提示词库/02-Agent写作与自动化提示词大全.md](03-系统使用说明书与提示词库/02-Agent写作与自动化提示词大全.md)
   - 后台定时配置：[03-系统使用说明书与提示词库/03-WorkBuddy定时自动化配置手册.md](03-系统使用说明书与提示词库/03-WorkBuddy定时自动化配置手册.md)
`;

const winAgentsMd = `# OneArk Windows 开箱即用自动化执行规范（AGENTS.md）

当用户要求你在 Windows 上安装、初始化或接入 OneArk 时，请按以下五阶段连续执行（不要在生成提示词后提前中断）：

## 阶段一：安装桌面端与 Skills（免 Node.js）

1. 运行本目录下的自动安装脚本：
   \`\`\`powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File ".\\01-Windows安装包-${arch}\\install-oneark.ps1"
   powershell -NoProfile -ExecutionPolicy Bypass -File ".\\02-建库与协作Skills\\install-skills.ps1"
   \`\`\`
2. 安装后桌面端位于 \`%LOCALAPPDATA%\\Programs\\OneArk\\OneArk.exe\`，免 Node 命令行位于 \`%LOCALAPPDATA%\\Programs\\OneArk\\oneark-cli.cmd\`（也可直接调用本包 \`02-建库与协作Skills\\oneark-cli.cmd\`）。

## 阶段二：对话式建库（或接入已有笔记库）

完整阅读并遵循 [02-建库与协作Skills/skills/notebook_setup/SKILL.md](02-建库与协作Skills/skills/notebook_setup/SKILL.md)：
- 先询问用户「已有现成 Markdown 目录」还是「从零新建知识库」，以及希望存放的路径与称呼；
- 若新建知识库，按 \`notebook_setup\` 分步访谈生成 \`01-personal/\`、\`02-areas/\`、\`03-projects/\`、\`04-archive/\` 及根级 \`AGENTS.md\` / \`CLAUDE.md\`（严禁留空占位符）。

## 阶段三：启动 OneArk 并挂载该知识库

\`\`\`powershell
Start-Process "$env:LOCALAPPDATA\\Programs\\OneArk\\OneArk.exe" -ArgumentList @("--vault", "<用户知识库绝对路径>")
\`\`\`

## 阶段四：Human-in-the-Loop 价值说明与确认卡点

挂载成功后，先用通俗语言向用户说明「Dream 碎片归纳、关键决策留痕、晨报与项目周复盘自动化」能解决的三大痛点，并询问是否一键配置落盘并跑通首轮初始化。

## 阶段五：后置连续闭环（用户确认后一口气跑完，不要停！）

1. 参考 [03-系统使用说明书与提示词库/02-Agent写作与自动化提示词大全.md](03-系统使用说明书与提示词库/02-Agent写作与自动化提示词大全.md) 与 [03-系统使用说明书与提示词库/03-WorkBuddy定时自动化配置手册.md](03-系统使用说明书与提示词库/03-WorkBuddy定时自动化配置手册.md)，将填好用户真实路径（\`oneark-cli.cmd\` 绝对路径 + 知识库绝对路径）的专属自动化手册写入用户知识库；
2. 调用 \`oneark-cli.cmd "<知识库路径>" dream-configure inbox --apply\`（及活跃项目的 \`work-capture\` / \`weekly-review\`）开启后台授权；
3. 基于建库访谈的真实目标，当场写入首篇决策基线、创建 1～3 条真实待办，并在对应 \`02-areas/<领域>/每日资讯/\` 生成首期当日 HTML 晨报（含 \`<meta name="oneark:type" content="morning-brief">\`）；
4. 再次调用 \`Start-Process "$env:LOCALAPPDATA\\Programs\\OneArk\\OneArk.exe" -ArgumentList @("--vault", "<用户知识库绝对路径>")\` 唤醒刷新工作台，向用户汇报开箱完成清单。
`;

fs.writeFileSync(path.join(kitDir, '00-从这里开始-交给Agent即可.md'), winQuickStart, 'utf8');
fs.writeFileSync(path.join(kitDir, 'AGENTS.md'), winAgentsMd, 'utf8');
fs.writeFileSync(
  path.join(kitDir, 'CLAUDE.md'),
  `# OneArk Windows 开箱即用包 · Claude Code 入口\n\n请直接阅读并严格遵循同目录下的 [AGENTS.md](AGENTS.md) 为用户完成 OneArk 安装、对话建库、桌面端挂载与自动化配置。人类用户速览见 [00-从这里开始-交给Agent即可.md](00-从这里开始-交给Agent即可.md)。\n`,
  'utf8',
);

// 2. 01-Windows安装包-x64
const zipDestName = `OneArk-win32-${arch}.zip`;
const zipDest = path.join(dirInstaller, zipDestName);
fs.copyFileSync(winZipSrc, zipDest);
const winHash = createHash('sha256').update(fs.readFileSync(zipDest)).digest('hex');
fs.writeFileSync(path.join(dirInstaller, 'SHA256SUMS.txt'), `${winHash}  ${zipDestName}\r\n`, 'utf8');

const installPs1 = `$ErrorActionPreference = 'Stop'
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ZipFile = Join-Path $ScriptDir '${zipDestName}'
$DestRoot = Join-Path $env:LOCALAPPDATA 'Programs\\OneArk'

if (-not (Test-Path $ZipFile)) {
  throw "找不到安装包: $ZipFile"
}

Write-Host "==> [1/3] 校验 ${zipDestName} SHA-256 完整性..."
$ActualHash = (Get-FileHash -Algorithm SHA256 $ZipFile).Hash.ToLower()
if ($ActualHash -ne '${winHash}') {
  throw "SHA-256 校验失败: 期望 ${winHash}，实际 $ActualHash"
}

Write-Host "==> [2/3] 解压安装 OneArk 至 $DestRoot ..."
$TempExtract = Join-Path $env:TEMP ("oneark-extract-" + [guid]::NewGuid().ToString('N'))
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::ExtractToDirectory($ZipFile, $TempExtract)
$InnerDir = Join-Path $TempExtract 'OneArk-win32-${arch}'
if (Test-Path $DestRoot) { Remove-Item -Recurse -Force $DestRoot }
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $DestRoot) | Out-Null
Move-Item -Path $InnerDir -Destination $DestRoot
Remove-Item -Recurse -Force $TempExtract

Write-Host "==> [3/3] 创建桌面快捷方式..."
try {
  $Desktop = [Environment]::GetFolderPath('Desktop')
  $ShortcutPath = Join-Path $Desktop 'OneArk.lnk'
  $WshShell = New-Object -ComObject WScript.Shell
  $Shortcut = $WshShell.CreateShortcut($ShortcutPath)
  $Shortcut.TargetPath = Join-Path $DestRoot 'OneArk.exe'
  $Shortcut.WorkingDirectory = $DestRoot
  $Shortcut.Save()
} catch {
  Write-Host "提示：跳过创建桌面快捷方式 ($($_.Exception.Message))"
}

Write-Host ""
Write-Host "OK: OneArk 已安装至 $DestRoot\\OneArk.exe"
Write-Host "免 Node 命令行: $DestRoot\\oneark-cli.cmd"
`;
fs.writeFileSync(path.join(dirInstaller, 'install-oneark.ps1'), installPs1, 'utf8');
fs.writeFileSync(
  path.join(dirInstaller, '一键安装到本机.cmd'),
  '@echo off\r\npowershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-oneark.ps1"\r\npause\r\n',
  'utf8',
);

// 3. 02-建库与协作Skills
const portableWinCli = [
  '@echo off',
  'setlocal',
  'chcp 65001 >nul',
  'set "APP_EXE=%LOCALAPPDATA%\\Programs\\OneArk\\OneArk.exe"',
  'set "CLI_JS=%LOCALAPPDATA%\\Programs\\OneArk\\resources\\app\\dist\\cli\\index.js"',
  'if defined ONEARK_EXE_PATH (',
  '  set "APP_EXE=%ONEARK_EXE_PATH%"',
  ')',
  'if not exist "%APP_EXE%" (',
  `  echo 错误：未找到 "%APP_EXE%"，请先运行 01-Windows安装包-${arch}\\一键安装到本机.cmd 1>&2`,
  '  exit /b 1',
  ')',
  'set ELECTRON_RUN_AS_NODE=1',
  '"%APP_EXE%" "%CLI_JS%" %*',
  '',
].join('\r\n');
fs.writeFileSync(path.join(dirSkills, 'oneark-cli.cmd'), portableWinCli, 'utf8');

const installSkillsPs1 = `$ErrorActionPreference = 'Stop'
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$SrcSkills = Join-Path $ScriptDir 'skills'
$SkillNames = @('notebook_setup', 'oneark-dream', 'oneark-work-capture', 'write-project-report', 'oneark-handoff')

function Copy-SkillsInto([string]$DestRoot) {
  New-Item -ItemType Directory -Force -Path $DestRoot | Out-Null
  foreach ($sk in $SkillNames) {
    $Target = Join-Path $DestRoot $sk
    if (Test-Path $Target) { Remove-Item -Recurse -Force $Target }
    Copy-Item -Recurse -Force (Join-Path $SrcSkills $sk) $Target
  }
  $AliasTarget = Join-Path $DestRoot 'oneark-setup'
  if (Test-Path $AliasTarget) { Remove-Item -Recurse -Force $AliasTarget }
  Copy-Item -Recurse -Force (Join-Path $SrcSkills 'notebook_setup') $AliasTarget
  Write-Host "OK: 已安装 5 套 OneArk Skills 至 $DestRoot"
}

Copy-SkillsInto (Join-Path $HOME '.agents\\skills')
foreach ($hostName in @('.claude', '.codex', '.cursor', '.workbuddy')) {
  $HostDir = Join-Path $HOME $hostName
  if (Test-Path $HostDir) {
    Copy-SkillsInto (Join-Path $HostDir 'skills')
  }
}
`;
fs.writeFileSync(path.join(dirSkills, 'install-skills.ps1'), installSkillsPs1, 'utf8');
fs.writeFileSync(
  path.join(dirSkills, '一键安装Skills.cmd'),
  '@echo off\r\npowershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-skills.ps1"\r\npause\r\n',
  'utf8',
);

for (const sk of ['notebook_setup', 'oneark-dream', 'oneark-work-capture', 'write-project-report', 'oneark-handoff']) {
  fs.cpSync(path.join(root, 'skills', sk), path.join(dirSkills, 'skills', sk), {
    recursive: true,
    filter: (source) => path.basename(source) !== '.DS_Store',
  });
}

const upstreamReviewInKit = path.join(dirSkills, 'skills/oneark-work-capture/references/upstream-review.md');
if (fs.existsSync(upstreamReviewInKit)) {
  const adjusted = fs
    .readFileSync(upstreamReviewInKit, 'utf8')
    .replace(
      /\(\.\.\/\.\.\/\.\.\/docs\/USER-AND-AGENT-GUIDE\.md[^)]*\)/g,
      '(../../../../03-系统使用说明书与提示词库/01-OneArk系统使用说明书.md)',
    );
  fs.writeFileSync(upstreamReviewInKit, adjusted, 'utf8');
}

// 4. 03-系统使用说明书与提示词库
for (const manual of [
  '01-OneArk系统使用说明书.md',
  '02-Agent写作与自动化提示词大全.md',
  '03-WorkBuddy定时自动化配置手册.md',
]) {
  fs.copyFileSync(path.join(templateDir, manual), path.join(dirManuals, manual));
}

// 5. Zero-host-path & broken relative link audit
const hostUser = os.userInfo().username;
const escapedHome = os.homedir().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const escapedUser = hostUser && hostUser.length >= 3 && hostUser !== 'runner' && hostUser !== 'runneradmin'
  ? hostUser.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  : null;
const piiPattern = new RegExp(
  [escapedHome, ...(escapedUser ? [`/Users/${escapedUser}`, `\\\\Users\\\\${escapedUser}`] : [])].join('|'),
  'i',
);
const mdFiles = [];
function walkKit(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkKit(full);
    } else if (ent.isFile() && /\.(md|txt|ps1|cmd|yaml|json)$/i.test(ent.name)) {
      const text = fs.readFileSync(full, 'utf8');
      if (piiPattern.test(text)) {
        throw new Error(`Personal identifier detected in Windows kit file: ${path.relative(kitDir, full)}`);
      }
      if (ent.name.endsWith('.md')) mdFiles.push(full);
    }
  }
}
walkKit(kitDir);

let checkedLinks = 0;
for (const mdFile of mdFiles) {
  const prose = fs.readFileSync(mdFile, 'utf8').replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, '');
  for (const [, target] of prose.matchAll(/\]\(([^)]+)\)/g)) {
    const url = target.startsWith('<') && target.endsWith('>') ? target.slice(1, -1) : target;
    if (/^(https?:|mailto:|#)/.test(url)) continue;
    const rel = decodeURIComponent(url.split('#')[0]);
    if (!rel) continue;
    const dest = path.resolve(path.dirname(mdFile), rel);
    if (!dest.startsWith(kitDir) || !fs.existsSync(dest)) {
      throw new Error(`Broken relative link in Windows kit ${path.relative(kitDir, mdFile)}: ${target}`);
    }
    checkedLinks++;
  }
}

// 6. Create final ZIP (PowerShell on Windows, Python/zip on macOS/Linux)
if (isWinHost) {
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:ONEARK_KIT_DIR, $env:ONEARK_KIT_ZIP, [IO.Compression.CompressionLevel]::Optimal, $true)`,
    ],
    { env: { ...process.env, ONEARK_KIT_DIR: kitDir, ONEARK_KIT_ZIP: outAsciiZip }, stdio: 'inherit' },
  );
  fs.copyFileSync(outAsciiZip, outZip);
} else if (process.platform === 'darwin') {
  // 显式标记中文文件名为 UTF-8，避免 Windows 解压时出现乱码和资源分支文件。
  execFileSync('python3', ['-m', 'zipfile', '-c', outAsciiZip, path.basename(kitDir)], {
    cwd: dist, stdio: 'inherit',
  });
  fs.copyFileSync(outAsciiZip, outZip);
} else {
  execFileSync('zip', ['-q', '-r', outAsciiZip, path.basename(kitDir)], { cwd: dist, stdio: 'inherit' });
  fs.copyFileSync(outAsciiZip, outZip);
}
fs.copyFileSync(winZipSrc, outVersionedStandaloneZip);

const zipSha256 = createHash('sha256').update(fs.readFileSync(outAsciiZip)).digest('hex');
console.log(
  JSON.stringify({
    version: verTag,
    kitDir,
    zip: outZip,
    asciiZip: outAsciiZip,
    standaloneZip: outVersionedStandaloneZip,
    sizeBytes: fs.statSync(outAsciiZip).size,
    sha256: zipSha256,
    markdownFiles: mdFiles.length,
    verifiedRelativeLinks: checkedLinks,
  }),
);
