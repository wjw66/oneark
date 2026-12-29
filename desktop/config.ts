import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppConfig, CloseBehavior, ExternalEditor } from './types';
import { normalizeLocale } from './vault/codes';

export function getOneArkHomeDir(customHomeDir?: string): string {
  if (customHomeDir) return path.resolve(expandHome(customHomeDir));
  const envHome = process.env.ONEARK_HOME?.trim();
  if (envHome) return path.resolve(expandHome(envHome));
  return path.join(os.homedir(), '.oneark');
}

export function getDemoVaultDir(customHomeDir?: string): string {
  return path.join(getOneArkHomeDir(customHomeDir), 'demo-vault');
}

export function getConfigFilePath(customHomeDir?: string): string {
  return path.join(getOneArkHomeDir(customHomeDir), 'config.json');
}

export function getDefaultConfig(customHomeDir?: string, platform: NodeJS.Platform = process.platform): AppConfig {
  const home = getOneArkHomeDir(customHomeDir);
  const closeBehavior: CloseBehavior = platform === 'win32' ? 'ask' : 'tray';
  return {
    activeVaultPath: '',
    uiDir: path.join(home, 'ui'),
    uiSnapshotsDir: path.join(home, 'ui-snapshots'),
    externalEditor: 'typora',
    globalHotkey: 'CommandOrControl+Shift+K',
    closeToTray: true,
    closeBehavior,
    locale: 'zh-CN',
    displayName: '',
  };
}

function normalizeCloseBehavior(
  rawBehavior: unknown,
  rawCloseToTray: unknown,
  platform: NodeJS.Platform = process.platform,
): { closeBehavior: CloseBehavior; closeToTray: boolean } {
  if (rawBehavior === 'ask' || rawBehavior === 'tray' || rawBehavior === 'quit') {
    return {
      closeBehavior: rawBehavior,
      closeToTray: rawBehavior !== 'quit',
    };
  }
  if (rawCloseToTray === false) {
    return { closeBehavior: 'quit', closeToTray: false };
  }
  // Legacy config without explicit closeBehavior: Windows prompts once so user can choose tray vs quit
  const fallback: CloseBehavior = platform === 'win32' ? 'ask' : 'tray';
  return { closeBehavior: fallback, closeToTray: true };
}

function normalizeDisplayName(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  return value.trim().slice(0, 32);
}

function normalizeEditor(value: unknown, fallback: ExternalEditor): ExternalEditor {
  if (value === 'typora' || value === 'obsidian' || value === 'default') {
    return value;
  }
  return fallback;
}

export function loadConfig(customHomeDir?: string, platform: NodeJS.Platform = process.platform): AppConfig {
  const defaults = getDefaultConfig(customHomeDir, platform);
  const configPath = getConfigFilePath(customHomeDir);

  if (!fs.existsSync(configPath)) {
    saveConfig(defaults, customHomeDir);
    return defaults;
  }

  try {
    const raw = fs.readFileSync(configPath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<AppConfig>;
    const closePrefs = normalizeCloseBehavior(parsed.closeBehavior, parsed.closeToTray, platform);
    return {
      activeVaultPath:
        typeof parsed.activeVaultPath === 'string'
          ? parsed.activeVaultPath
          : defaults.activeVaultPath,
      uiDir:
        typeof parsed.uiDir === 'string' && parsed.uiDir.trim()
          ? expandHome(parsed.uiDir.trim())
          : defaults.uiDir,
      uiSnapshotsDir:
        typeof parsed.uiSnapshotsDir === 'string' && parsed.uiSnapshotsDir.trim()
          ? expandHome(parsed.uiSnapshotsDir.trim())
          : defaults.uiSnapshotsDir,
      externalEditor: normalizeEditor(parsed.externalEditor, defaults.externalEditor),
      globalHotkey:
        typeof parsed.globalHotkey === 'string' && parsed.globalHotkey.trim()
          ? parsed.globalHotkey.trim()
          : defaults.globalHotkey,
      closeToTray: closePrefs.closeToTray,
      closeBehavior: closePrefs.closeBehavior,
      locale: normalizeLocale(parsed.locale, defaults.locale),
      displayName: normalizeDisplayName(parsed.displayName, defaults.displayName),
    };
  } catch {
    try {
      saveConfig(defaults, customHomeDir);
    } catch {
      // Boot with defaults in memory if config path is unwritable.
    }
    return defaults;
  }
}

export function saveConfig(config: AppConfig, customHomeDir?: string): void {
  const configPath = getConfigFilePath(customHomeDir);
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${configPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(config, null, 2)}\n`, 'utf-8');
  fs.renameSync(tmpPath, configPath);
}

export function updateConfig(
  patch: Partial<AppConfig>,
  customHomeDir?: string,
  platform: NodeJS.Platform = process.platform,
): AppConfig {
  const current = loadConfig(customHomeDir, platform);
  let nextCloseBehavior: CloseBehavior = current.closeBehavior;
  let nextCloseToTray: boolean = current.closeToTray;
  if (patch.closeBehavior === 'ask' || patch.closeBehavior === 'tray' || patch.closeBehavior === 'quit') {
    nextCloseBehavior = patch.closeBehavior;
    nextCloseToTray = patch.closeBehavior !== 'quit';
  } else if (typeof patch.closeToTray === 'boolean') {
    nextCloseToTray = patch.closeToTray;
    nextCloseBehavior = patch.closeToTray ? 'tray' : 'quit';
  }

  const next: AppConfig = {
    ...current,
    ...patch,
    closeToTray: nextCloseToTray,
    closeBehavior: nextCloseBehavior,
    uiDir: patch.uiDir ? expandHome(patch.uiDir) : current.uiDir,
    uiSnapshotsDir: patch.uiSnapshotsDir
      ? expandHome(patch.uiSnapshotsDir)
      : current.uiSnapshotsDir,
    externalEditor:
      patch.externalEditor !== undefined
        ? normalizeEditor(patch.externalEditor, current.externalEditor)
        : current.externalEditor,
    locale:
      patch.locale !== undefined
        ? normalizeLocale(patch.locale, current.locale)
        : current.locale,
    displayName:
      patch.displayName !== undefined
        ? normalizeDisplayName(patch.displayName, current.displayName)
        : current.displayName,
  };
  saveConfig(next, customHomeDir);
  return next;
}

export function parseVaultArg(argv: string[]): string | null {
  const idx = argv.findIndex((arg) => arg === '--vault');
  if (idx !== -1 && argv[idx + 1]) {
    return path.resolve(expandHome(argv[idx + 1]));
  }
  const prefixed = argv.find((arg) => arg.startsWith('--vault='));
  if (prefixed) {
    return path.resolve(expandHome(prefixed.slice('--vault='.length)));
  }
  return null;
}

function expandHome(inputPath: string): string {
  if (inputPath === '~') {
    return os.homedir();
  }
  if (inputPath.startsWith('~/')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}
