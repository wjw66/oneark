import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { build as viteBuild } from 'vite';

const require = createRequire(import.meta.url);

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const releaseVersion = pkg.version || '0.4.1';
const bundleId = 'com.oneark.desktop';

if (process.platform !== 'darwin') {
  throw new Error('package-macos.mjs must be executed on macOS');
}

const electronAppSrc = path.join(root, 'node_modules/electron/dist/Electron.app');
if (!fs.existsSync(electronAppSrc)) {
  throw new Error('Missing node_modules/electron/dist/Electron.app');
}

const fileArch = execFileSync('/usr/bin/file', [path.join(electronAppSrc, 'Contents/MacOS/Electron')], {
  encoding: 'utf8',
});
if (!fileArch.includes('arm64')) {
  throw new Error(`Expected Apple Silicon (arm64) Electron binary, got: ${fileArch.trim()}`);
}

for (const required of [
  path.join(dist, 'desktop', 'main.js'),
  path.join(dist, 'cli', 'index.js'),
  path.join(dist, 'renderer', 'index.html'),
]) {
  fs.accessSync(required);
}

// --- Pure Node PNG generator for OneArk custom Sailboat macOS squircle icon (1024x1024 RGBA) ---
const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const v0x = cx - ax;
  const v0y = cy - ay;
  const v1x = bx - ax;
  const v1y = by - ay;
  const v2x = px - ax;
  const v2y = py - ay;
  const dot00 = v0x * v0x + v0y * v0y;
  const dot01 = v0x * v1x + v0y * v1y;
  const dot02 = v0x * v2x + v0y * v2y;
  const dot11 = v1x * v1x + v1y * v1y;
  const dot12 = v1x * v2x + v1y * v2y;
  const invDenom = 1 / (dot00 * dot11 - dot01 * dot01);
  const u = (dot11 * dot02 - dot01 * dot12) * invDenom;
  const v = (dot00 * dot12 - dot01 * dot02) * invDenom;
  return u >= 0 && v >= 0 && u + v <= 1;
}

function generateOneArkMasterPng(size = 1024) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const margin = size * 0.088;
  const half = size / 2 - margin;
  const center = size / 2;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * (1 + size * 4);
    raw[rowOffset] = 0; // filter: None
    const ny = y / size;

    for (let x = 0; x < size; x++) {
      const pxOffset = rowOffset + 1 + x * 4;
      const dx = Math.abs(x + 0.5 - center) / half;
      const dy = Math.abs(y + 0.5 - center) / half;
      // Superellipse (squircle n=4.6) matching macOS icon silhouette with 2px AA feather
      const dist = Math.pow(Math.pow(dx, 4.6) + Math.pow(dy, 4.6), 1 / 4.6);
      if (dist > 1.006) continue;
      const edgeAlpha = dist <= 0.996 ? 1 : Math.max(0, Math.min(1, (1.006 - dist) / 0.01));

      // Emerald editorial gradient (#256C53 -> #154031)
      const nx = x / size;
      const t = Math.min(1, Math.max(0, nx * 0.35 + ny * 0.75));
      let r = Math.round(39 * (1 - t) + 20 * t);
      let g = Math.round(112 * (1 - t) + 64 * t);
      let b = Math.round(86 * (1 - t) + 49 * t);

      // Subtle inner warm glow near top-left
      const glow = Math.max(0, 1 - Math.hypot(nx - 0.3, ny - 0.22) * 1.45) * 0.14;
      r = Math.min(255, Math.round(r + 120 * glow));
      g = Math.min(255, Math.round(g + 150 * glow));
      b = Math.min(255, Math.round(b + 120 * glow));

      // Sailboat vector geometry in normalized [0,1] space:
      // 1) Main left/tall sail: (0.485, 0.205) -> (0.485, 0.655) -> (0.255, 0.655)
      const inMainSail = pointInTriangle(nx, ny, 0.482, 0.205, 0.482, 0.655, 0.255, 0.655);
      // 2) Right foresail: (0.518, 0.275) -> (0.518, 0.655) -> (0.745, 0.655)
      const inForeSail = pointInTriangle(nx, ny, 0.518, 0.285, 0.518, 0.655, 0.742, 0.655);
      // 3) Ark hull trapezoid: y in [0.692, 0.778], tapered bottom
      const hullT = (ny - 0.692) / (0.778 - 0.692);
      const hullHalfW = 0.268 - 0.068 * Math.max(0, Math.min(1, hullT));
      const inHull = ny >= 0.692 && ny <= 0.778 && Math.abs(nx - 0.5) <= hullHalfW;
      // 4) Calm horizon reflection bar below hull
      const inWave =
        ny >= 0.812 &&
        ny <= 0.832 &&
        Math.abs(nx - 0.5) <= 0.145 &&
        Math.hypot((Math.abs(nx - 0.5) - 0.135) / 0.01, (ny - 0.822) / 0.01) <= 1.5;

      if (inMainSail || inHull) {
        // Warm paper ivory (#F7F5EE)
        r = 247;
        g = 245;
        b = 238;
      } else if (inForeSail) {
        // Soft sage-tinted ivory (#DCE9E2) for depth contrast
        r = 220;
        g = 234;
        b = 226;
      } else if (inWave || Math.abs(nx - 0.5) <= 0.135 && ny >= 0.812 && ny <= 0.832) {
        // Warm gold horizon accent (#D8B979)
        r = Math.round(r * 0.35 + 216 * 0.65);
        g = Math.round(g * 0.35 + 185 * 0.65);
        b = Math.round(b * 0.35 + 121 * 0.65);
      }

      raw[pxOffset] = r;
      raw[pxOffset + 1] = g;
      raw[pxOffset + 2] = b;
      raw[pxOffset + 3] = Math.round(edgeAlpha * 255);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIcnsFile(destIcnsPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-icon-'));
  try {
    const masterPng = path.join(tmpDir, 'master.png');
    fs.writeFileSync(masterPng, generateOneArkMasterPng(1024));
    const iconset = path.join(tmpDir, 'oneark.iconset');
    fs.mkdirSync(iconset);
    const specs = [
      ['icon_16x16.png', 16],
      ['icon_16x16@2x.png', 32],
      ['icon_32x32.png', 32],
      ['icon_32x32@2x.png', 64],
      ['icon_128x128.png', 128],
      ['icon_128x128@2x.png', 256],
      ['icon_256x256.png', 256],
      ['icon_256x256@2x.png', 512],
      ['icon_512x512.png', 512],
      ['icon_512x512@2x.png', 1024],
    ];
    for (const [name, px] of specs) {
      execFileSync('/usr/bin/sips', ['-z', String(px), String(px), masterPng, '--out', path.join(iconset, name)], {
        stdio: 'ignore',
      });
    }
    execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', destIcnsPath], { stdio: 'inherit' });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function plistSet(plistPath, key, value, type = '-string') {
  execFileSync('/usr/bin/plutil', ['-replace', key, type, value, plistPath], { stdio: 'inherit' });
}

function plistRemoveIfPresent(plistPath, key) {
  try {
    execFileSync('/usr/bin/plutil', ['-remove', key, plistPath], { stdio: 'ignore' });
  } catch {
    // Key not present
  }
}

const outApp = path.join(dist, 'OneArk.app');
const outDmg = path.join(dist, 'OneArk-macOS-arm64.dmg');

fs.rmSync(outApp, { recursive: true, force: true });
fs.rmSync(outDmg, { force: true });

// 1. Clone Electron.app preserving all macOS framework symlinks via ditto
execFileSync('/usr/bin/ditto', [electronAppSrc, outApp], { stdio: 'inherit' });

// 2. Rename main executable and customize main Info.plist
const contentsDir = path.join(outApp, 'Contents');
const macosDir = path.join(contentsDir, 'MacOS');
const resourcesDir = path.join(contentsDir, 'Resources');
const frameworksDir = path.join(contentsDir, 'Frameworks');

fs.renameSync(path.join(macosDir, 'Electron'), path.join(macosDir, 'OneArk'));
const mainPlist = path.join(contentsDir, 'Info.plist');
plistRemoveIfPresent(mainPlist, 'ElectronAsarIntegrity');
plistSet(mainPlist, 'CFBundleIdentifier', bundleId);
plistSet(mainPlist, 'CFBundleName', 'OneArk');
plistSet(mainPlist, 'CFBundleDisplayName', 'OneArk');
plistSet(mainPlist, 'CFBundleExecutable', 'OneArk');
plistSet(mainPlist, 'CFBundleIconFile', 'oneark.icns');
plistSet(mainPlist, 'CFBundleShortVersionString', releaseVersion);
plistSet(mainPlist, 'CFBundleVersion', releaseVersion);
plistSet(mainPlist, 'LSApplicationCategoryType', 'public.app-category.productivity');

// 3. Rename all four Chromium Helper app bundles and update their Info.plist files
for (const suffix of ['', ' (GPU)', ' (Plugin)', ' (Renderer)']) {
  const oldName = `Electron Helper${suffix}`;
  const newName = `OneArk Helper${suffix}`;
  const oldBundle = path.join(frameworksDir, `${oldName}.app`);
  const newBundle = path.join(frameworksDir, `${newName}.app`);
  if (!fs.existsSync(oldBundle)) continue;
  fs.renameSync(path.join(oldBundle, 'Contents/MacOS', oldName), path.join(oldBundle, 'Contents/MacOS', newName));
  const helperPlist = path.join(oldBundle, 'Contents/Info.plist');
  plistSet(helperPlist, 'CFBundleIdentifier', `${bundleId}.helper`);
  plistSet(helperPlist, 'CFBundleName', newName);
  plistSet(helperPlist, 'CFBundleDisplayName', newName);
  plistSet(helperPlist, 'CFBundleExecutable', newName);
  fs.renameSync(oldBundle, newBundle);
}

// 4. Replace default_app.asar & electron.icns with OneArk icon, compiled app payload, default-ui, and zero-Node CLI wrapper
fs.rmSync(path.join(resourcesDir, 'default_app.asar'), { force: true });
fs.rmSync(path.join(resourcesDir, 'electron.icns'), { force: true });
buildIcnsFile(path.join(resourcesDir, 'oneark.icns'));

const appPayloadDir = path.join(resourcesDir, 'app');
fs.mkdirSync(path.join(appPayloadDir, 'dist'), { recursive: true });
const pkgMeta = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
for (const folder of ['desktop', 'core', 'contracts', 'cli']) {
  fs.cpSync(path.join(dist, folder), path.join(appPayloadDir, 'dist', folder), { recursive: true });
}

await viteBuild({
  configFile: false,
  logLevel: 'silent',
  build: {
    ssr: path.join(root, 'desktop', 'main.ts'),
    outDir: path.join(appPayloadDir, 'dist', 'desktop'),
    emptyOutDir: false,
    sourcemap: false,
    minify: false,
    rolldownOptions: {
      external: ['electron', /^node:/],
      output: {
        format: 'cjs',
        entryFileNames: 'main.bundle.cjs',
        codeSplitting: false,
      },
    },
  },
});
await viteBuild({
  configFile: false,
  logLevel: 'silent',
  build: {
    ssr: path.join(root, 'core', 'vault', 'scan-worker.ts'),
    outDir: path.join(appPayloadDir, 'dist', 'core', 'vault'),
    emptyOutDir: false,
    sourcemap: false,
    minify: false,
    rolldownOptions: {
      external: ['electron', /^node:/],
      output: {
        format: 'cjs',
        entryFileNames: 'scan-worker.js',
        codeSplitting: false,
      },
    },
  },
});

fs.writeFileSync(
  path.join(appPayloadDir, 'package.json'),
  JSON.stringify(
    {
      name: pkgMeta.name,
      productName: 'OneArk',
      version: releaseVersion,
      main: 'dist/desktop/main.bundle.cjs',
    },
    null,
    2,
  ) + '\n',
  'utf8',
);

const defaultUiDest = path.join(resourcesDir, 'default-ui');
fs.cpSync(path.join(dist, 'renderer'), defaultUiDest, { recursive: true });
const {
  computeDirectoryFingerprint,
  computeDirectoryStatKey,
  FACTORY_STAMP_FILE,
} = require(path.join(dist, 'desktop', 'ui-manager.js'));
fs.writeFileSync(
  path.join(defaultUiDest, FACTORY_STAMP_FILE),
  JSON.stringify(
    {
      factoryBuildId: computeDirectoryFingerprint(defaultUiDest),
      statKey: computeDirectoryStatKey(defaultUiDest),
    },
    null,
    2,
  ) + '\n',
  'utf8',
);
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(resourcesDir, 'OneArk-LICENSE.txt'));

const binDir = path.join(resourcesDir, 'bin');
fs.mkdirSync(binDir, { recursive: true });
const embeddedCliWrapper = `#!/bin/sh
set -eu
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
APP_CONTENTS="$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)"
exec env ELECTRON_RUN_AS_NODE=1 "$APP_CONTENTS/MacOS/OneArk" "$APP_CONTENTS/Resources/app/dist/cli/index.js" "$@"
`;
const embeddedCliPath = path.join(binDir, 'oneark-cli');
fs.writeFileSync(embeddedCliPath, embeddedCliWrapper, { mode: 0o755 });
fs.chmodSync(embeddedCliPath, 0o755);

// 5. Ad-hoc codesign deeply and verify strict bundle signature integrity
execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', outApp], { stdio: 'inherit' });
execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', outApp], { stdio: 'inherit' });

// 6. Build standard macOS drag-to-Applications DMG (compressed UDZO)
const dmgStage = fs.mkdtempSync(path.join(os.tmpdir(), 'oneark-dmg-stage-'));
try {
  execFileSync('/usr/bin/ditto', [outApp, path.join(dmgStage, 'OneArk.app')], { stdio: 'inherit' });
  fs.symlinkSync('/Applications', path.join(dmgStage, 'Applications'));
  execFileSync(
    '/usr/bin/hdiutil',
    ['create', '-volname', 'OneArk', '-srcfolder', dmgStage, '-ov', '-format', 'UDZO', outDmg],
    { stdio: 'inherit' },
  );
} finally {
  fs.rmSync(dmgStage, { recursive: true, force: true });
}

const dmgSha256 = createHash('sha256').update(fs.readFileSync(outDmg)).digest('hex');
console.log(JSON.stringify({ app: outApp, dmg: outDmg, sha256: dmgSha256, sizeBytes: fs.statSync(outDmg).size }));
