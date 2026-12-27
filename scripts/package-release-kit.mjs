import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, 'dist');
const templateDir = path.join(root, 'scripts', 'release-kit');
const dmgSrc = path.join(dist, 'OneArk-macOS-arm64.dmg');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const verTag = `v${pkg.version || '0.4.1'}`;

if (!fs.existsSync(dmgSrc)) {
  throw new Error('Missing dist/OneArk-macOS-arm64.dmg — run `pnpm run package:macos` first.');
}

const releaseFolderName = `OneArk-macOS-arm64-${verTag}`;
const kitDir = path.join(dist, releaseFolderName);
const outZip = path.join(dist, `OneArk-macOS-arm64-${verTag}-开箱即用包.zip`);
const outAsciiZip = path.join(dist, `OneArk-macOS-arm64-${verTag}-AgentKit.zip`);
const outVersionedDmg = path.join(dist, `OneArk-macOS-arm64-${verTag}.dmg`);

fs.rmSync(kitDir, { recursive: true, force: true });
fs.rmSync(outZip, { force: true });
fs.rmSync(outAsciiZip, { force: true });
fs.rmSync(outVersionedDmg, { force: true });

const dirInstaller = path.join(kitDir, '01-Mac安装包-AppleSilicon');
const dirSkills = path.join(kitDir, '02-建库与协作Skills');
const dirManuals = path.join(kitDir, '03-系统使用说明书与提示词库');
fs.mkdirSync(dirInstaller, { recursive: true });
fs.mkdirSync(path.join(dirSkills, 'skills'), { recursive: true });
fs.mkdirSync(dirManuals, { recursive: true });

// 1. Root agent & human entrypoints
fs.copyFileSync(
  path.join(templateDir, '00-从这里开始-交给Agent即可.md'),
  path.join(kitDir, '00-从这里开始-交给Agent即可.md'),
);
fs.copyFileSync(path.join(templateDir, 'AGENTS.md'), path.join(kitDir, 'AGENTS.md'));
fs.writeFileSync(
  path.join(kitDir, 'CLAUDE.md'),
  `# OneArk 开箱即用包 · Claude Code 入口\n\n请直接阅读并严格遵循同目录下的 [AGENTS.md](AGENTS.md) 为用户完成 OneArk 安装、对话建库、桌面端挂载与自动化配置。人类用户速览见 [00-从这里开始-交给Agent即可.md](00-从这里开始-交给Agent即可.md)。\n`,
  'utf8',
);

// 2. 01-Mac安装包-AppleSilicon: DMG + SHA256SUMS + one-click installer script
const dmgDest = path.join(dirInstaller, 'OneArk-macOS-arm64.dmg');
fs.copyFileSync(dmgSrc, dmgDest);
const dmgHash = createHash('sha256').update(fs.readFileSync(dmgDest)).digest('hex');
fs.writeFileSync(path.join(dirInstaller, 'SHA256SUMS.txt'), `${dmgHash}  OneArk-macOS-arm64.dmg\n`, 'utf8');

const installerCommand = `#!/bin/sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
DMG_FILE="$SCRIPT_DIR/OneArk-macOS-arm64.dmg"
AUTO_YES=0
DEST_APPS="/Applications"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --yes|-y) AUTO_YES=1; shift ;;
    --dest) DEST_APPS="$2"; shift 2 ;;
    *) shift ;;
  esac
done

ARCH="$(uname -m)"
if [ "$ARCH" != "arm64" ]; then
  echo "错误：当前 Mac 架构为 $ARCH，本安装包仅适用于 Apple Silicon（M1/M2/M3/M4，arm64）。" >&2
  exit 1
fi

if [ ! -f "$DMG_FILE" ]; then
  echo "错误：找不到安装包 $DMG_FILE" >&2
  exit 1
fi

echo "==> [1/4] 校验 OneArk-macOS-arm64.dmg 完整性..."
(cd "$SCRIPT_DIR" && /usr/bin/shasum -a 256 -c SHA256SUMS.txt)

mkdir -p "$DEST_APPS" 2>/dev/null || true
if [ ! -w "$DEST_APPS" ]; then
  DEST_APPS="$HOME/Applications"
  mkdir -p "$DEST_APPS"
  echo "提示：/Applications 当前无直接写权限，自动改为安装至 $DEST_APPS"
fi

TARGET_APP="$DEST_APPS/OneArk.app"
if [ -d "$TARGET_APP" ] && [ "$AUTO_YES" -ne 1 ]; then
  printf "检测到已存在 %s，是否覆盖升级？[Y/n] " "$TARGET_APP"
  read -r REPLY || REPLY="y"
  case "$REPLY" in
    [Nn]*) echo "已取消安装。"; exit 0 ;;
  esac
fi

MNT_DIR="$(mktemp -d /tmp/oneark-install-mnt-XXXXXX)"
cleanup() {
  /usr/bin/hdiutil detach "$MNT_DIR" -force >/dev/null 2>&1 || true
  rm -rf "$MNT_DIR"
}
trap cleanup EXIT

echo "==> [2/4] 挂载安装镜像并拷贝 OneArk.app 至 $DEST_APPS ..."
/usr/bin/hdiutil attach "$DMG_FILE" -nobrowse -readonly -mountpoint "$MNT_DIR" >/dev/null
rm -rf "$TARGET_APP"
/usr/bin/ditto "$MNT_DIR/OneArk.app" "$TARGET_APP"
/usr/bin/hdiutil detach "$MNT_DIR" >/dev/null

echo "==> [3/4] 清理 macOS 下载隔离标记 (quarantine)..."
/usr/bin/xattr -cr "$TARGET_APP" 2>/dev/null || true

echo "==> [4/4] 校验应用签名完整性..."
/usr/bin/codesign --verify --deep --strict "$TARGET_APP"

echo ""
echo "✅ OneArk 已成功安装至：$TARGET_APP"
echo "   免 Node 命令行路径：$TARGET_APP/Contents/Resources/bin/oneark-cli"
`;
const installerPath = path.join(dirInstaller, '一键安装到应用程序.command');
fs.writeFileSync(installerPath, installerCommand, { mode: 0o755 });
fs.chmodSync(installerPath, 0o755);

// 3. 02-建库与协作Skills: zero-Node CLI wrapper + Skills installer + 5 core skills
const portableCliWrapper = `#!/bin/sh
set -eu

find_app() {
  if [ -n "\${ONEARK_APP_PATH:-}" ] && [ -x "\$ONEARK_APP_PATH/Contents/MacOS/OneArk" ]; then
    printf "%s" "\$ONEARK_APP_PATH"
    return 0
  fi
  for candidate in "/Applications/OneArk.app" "\$HOME/Applications/OneArk.app"; do
    if [ -x "\$candidate/Contents/MacOS/OneArk" ]; then
      printf "%s" "\$candidate"
      return 0
    fi
  done
  return 1
}

if ! APP_PATH="\$(find_app)"; then
  echo "错误：未在 /Applications 或 ~/Applications 找到 OneArk.app。请先运行 01-Mac安装包-AppleSilicon/一键安装到应用程序.command" >&2
  exit 1
fi

exec env ELECTRON_RUN_AS_NODE=1 "\$APP_PATH/Contents/MacOS/OneArk" "\$APP_PATH/Contents/Resources/app/dist/cli/index.js" "\$@"
`;
const portableCliPath = path.join(dirSkills, 'oneark-cli');
fs.writeFileSync(portableCliPath, portableCliWrapper, { mode: 0o755 });
fs.chmodSync(portableCliPath, 0o755);

const installSkillsSh = `#!/bin/sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
SRC_SKILLS="$SCRIPT_DIR/skills"
CUSTOM_TARGET=""

if [ "\${1:-}" = "--target" ] && [ -n "\${2:-}" ]; then
  CUSTOM_TARGET="$2"
fi

copy_into() {
  DEST_ROOT="$1"
  mkdir -p "$DEST_ROOT"
  for sk in notebook_setup oneark-dream oneark-work-capture write-project-report oneark-handoff; do
    rm -rf "$DEST_ROOT/$sk"
    cp -R "$SRC_SKILLS/$sk" "$DEST_ROOT/$sk"
  done
  # Provide convenient oneark-setup alias alongside notebook_setup
  rm -rf "$DEST_ROOT/oneark-setup"
  cp -R "$SRC_SKILLS/notebook_setup" "$DEST_ROOT/oneark-setup"
  echo "✅ 已安装 5 套 OneArk Skills 至：$DEST_ROOT"
}

if [ -n "$CUSTOM_TARGET" ]; then
  copy_into "$CUSTOM_TARGET"
  exit 0
fi

INSTALLED=0
# Always install to universal ~/.agents/skills
copy_into "$HOME/.agents/skills"
INSTALLED=1

# Also sync to existing Claude Code / Codex / Cursor skill directories if their parent config dir exists
for host_dir in "$HOME/.claude" "$HOME/.codex" "$HOME/.cursor" "$HOME/.workbuddy"; do
  if [ -d "$host_dir" ]; then
    copy_into "$host_dir/skills"
  fi
done
`;
const installSkillsPath = path.join(dirSkills, '一键安装Skills到宿主.sh');
fs.writeFileSync(installSkillsPath, installSkillsSh, { mode: 0o755 });
fs.chmodSync(installSkillsPath, 0o755);

for (const sk of ['notebook_setup', 'oneark-dream', 'oneark-work-capture', 'write-project-report', 'oneark-handoff']) {
  const srcSk = path.join(root, 'skills', sk);
  const dstSk = path.join(dirSkills, 'skills', sk);
  fs.cpSync(srcSk, dstSk, {
    recursive: true,
    filter: (source) => path.basename(source) !== '.DS_Store',
  });
}

// Ensure standalone relative link inside upstream-review.md points to the kit's own manual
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

// 5. Audit kit directory before zipping: ZERO host user paths & ZERO broken relative Markdown links
const hostUser = os.userInfo().username;
const escapedHome = os.homedir().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const escapedUser = hostUser && hostUser.length >= 3 && hostUser !== 'runner'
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
    } else if (ent.isFile() && /\.(md|txt|sh|command|yaml|json)$/i.test(ent.name)) {
      const text = fs.readFileSync(full, 'utf8');
      if (piiPattern.test(text)) {
        throw new Error(`Personal identifier detected in kit file: ${path.relative(kitDir, full)}`);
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
      throw new Error(`Broken relative link in kit ${path.relative(kitDir, mdFile)}: ${target}`);
    }
    checkedLinks++;
  }
}

// 6. Create final macOS UTF-8 + executable-preserving ZIP via ditto (both localized & GitHub Release ASCII filenames)
execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', kitDir, outZip], {
  stdio: 'inherit',
});
fs.copyFileSync(outZip, outAsciiZip);
fs.copyFileSync(dmgSrc, outVersionedDmg);

const zipSha256 = createHash('sha256').update(fs.readFileSync(outZip)).digest('hex');
console.log(
  JSON.stringify({
    version: verTag,
    kitDir,
    zip: outZip,
    asciiZip: outAsciiZip,
    versionedDmg: outVersionedDmg,
    sizeBytes: fs.statSync(outZip).size,
    sha256: zipSha256,
    markdownFiles: mdFiles.length,
    verifiedRelativeLinks: checkedLinks,
  }),
);
