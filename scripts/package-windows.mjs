import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, 'dist');
const arch = process.argv[2] ?? 'x64';
if (!['x64', 'arm64'].includes(arch)) throw new Error('Expected x64 or arm64');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'node_modules/electron/package.json'), 'utf8'));
const app = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const win = process.platform === 'win32';
const runtimeName = `electron-v${version}-win32-${arch}.zip`;
const release = `https://github.com/electron/electron/releases/download/v${version}/`;
const cache = path.join(dist, 'windows-runtime');
const runtime = path.join(cache, runtimeName);
const sums = path.join(cache, `SHASUMS256-v${version}.txt`);
const out = path.join(dist, `OneArk-win32-${arch}`);
const archive = out + '.zip';

function download(name, destination) {
  const temp = destination + '.part';
  try {
    execFileSync(win ? 'curl.exe' : 'curl', [
      '--fail', '--location', '--silent', '--show-error', '--retry', '2',
      '--connect-timeout', '18', '--max-time', '240', '--output', temp, release + name,
    ], { stdio: 'inherit' });
    fs.renameSync(temp, destination);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function powershell(script, env) {
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; ${script}`],
    { env: { ...process.env, ...env }, stdio: 'inherit' });
}

fs.accessSync(path.join(dist, 'desktop', 'main.js'));
fs.accessSync(path.join(dist, 'cli', 'index.js'));
fs.accessSync(path.join(dist, 'renderer', 'index.html'));
fs.mkdirSync(cache, { recursive: true });
if (!fs.existsSync(sums)) download('SHASUMS256.txt', sums);
if (!fs.existsSync(runtime)) download(runtimeName, runtime);
const expected = fs.readFileSync(sums, 'utf8').split(/\r?\n/)
  .map(line => line.trim().split(/\s+/)).find(parts => parts[1]?.replace(/^\*/, '') === runtimeName)?.[0];
if (!expected || !/^[0-9a-f]{64}$/i.test(expected)) throw new Error(`Missing SHA-256 for ${runtimeName}`);
const actual = createHash('sha256');
for await (const block of fs.createReadStream(runtime)) actual.update(block);
if (actual.digest('hex') !== expected) {
  fs.rmSync(runtime, { force: true });
  throw new Error(`SHA-256 verification failed for ${runtimeName}`);
}

fs.rmSync(out, { recursive: true, force: true });
fs.rmSync(archive, { force: true });
fs.mkdirSync(out);
if (win) {
  powershell('[IO.Compression.ZipFile]::ExtractToDirectory($env:ONEARK_RUNTIME_ZIP, $env:ONEARK_PACKAGE_DIR)',
    { ONEARK_RUNTIME_ZIP: runtime, ONEARK_PACKAGE_DIR: out });
} else {
  execFileSync('unzip', ['-q', runtime, '-d', out], { stdio: 'inherit' });
}
fs.renameSync(path.join(out, 'electron.exe'), path.join(out, 'OneArk.exe'));
const resources = path.join(out, 'resources');
fs.rmSync(path.join(resources, 'default_app.asar'), { force: true });
const appDir = path.join(resources, 'app');
fs.mkdirSync(path.join(appDir, 'dist'), { recursive: true });
fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({
  name: app.name, productName: 'OneArk', version: app.version, main: app.main,
}, null, 2) + '\n');
for (const folder of ['desktop', 'core', 'contracts', 'cli']) {
  fs.cpSync(path.join(dist, folder), path.join(appDir, 'dist', folder), { recursive: true });
}
fs.cpSync(path.join(dist, 'renderer'), path.join(resources, 'default-ui'), { recursive: true });
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(out, 'OneArk-LICENSE.txt'));
fs.writeFileSync(
  path.join(out, 'oneark-cli.cmd'),
  '@echo off\r\nsetlocal\r\nchcp 65001 >nul\r\nset ELECTRON_RUN_AS_NODE=1\r\n"%~dp0OneArk.exe" "%~dp0resources\\app\\dist\\cli\\index.js" %*\r\n',
  'utf8',
);
if (win) {
  powershell('[IO.Compression.ZipFile]::CreateFromDirectory($env:ONEARK_PACKAGE_DIR, $env:ONEARK_PACKAGE_ZIP, [IO.Compression.CompressionLevel]::Optimal, $true)',
    { ONEARK_PACKAGE_DIR: out, ONEARK_PACKAGE_ZIP: archive });
} else {
  execFileSync('zip', ['-q', '-r', archive, path.basename(out)], { cwd: dist, stdio: 'inherit' });
}
console.log(archive);
