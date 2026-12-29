import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { shell } from 'electron';
import type { ExternalEditor, OpenFileResult } from '../types';

export class ExternalOpenError extends Error {
  readonly code: string;
  readonly fallbackAvailable: boolean;
  constructor(code: string, message: string, fallbackAvailable = false) {
    super(message);
    this.code = code;
    this.fallbackAvailable = fallbackAvailable;
    this.name = 'ExternalOpenError';
  }
}

function runMacOpenWithApp(appName: string, absPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('open', ['-a', appName, absPath], (err, _stdout, stderr) => {
      if (err) {
        const detail = (stderr || err.message || '').trim();
        reject(new Error(detail || `Failed to launch ${appName}`));
        return;
      }
      resolve();
    });
  });
}

function resolveWindowsExecutable(exeName: string, candidatePaths: string[]): Promise<string | null> {
  for (const cand of candidatePaths) {
    if (cand && fs.existsSync(cand)) return Promise.resolve(cand);
  }
  return new Promise((resolve) => {
    execFile('where.exe', [exeName], (err, stdout) => {
      if (err || !stdout) {
        resolve(null);
        return;
      }
      const first = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((s) => Boolean(s) && fs.existsSync(s));
      resolve(first ?? null);
    });
  });
}

async function openWithWindowsEditor(editor: 'typora' | 'obsidian', absPath: string): Promise<void> {
  if (editor === 'obsidian') {
    const obsidianCandidates = [
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Obsidian', 'Obsidian.exe') : '',
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Obsidian', 'Obsidian.exe') : '',
      process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Obsidian', 'Obsidian.exe') : '',
    ];
    const exe = await resolveWindowsExecutable('Obsidian.exe', obsidianCandidates);
    if (!exe) {
      throw new Error('Obsidian.exe not found');
    }
    await shell.openExternal(`obsidian://open?path=${encodeURIComponent(absPath)}`);
    return;
  }

  const typoraCandidates = [
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Typora', 'Typora.exe') : '',
    process.env['ProgramFiles(x86)'] ? path.join(process.env['ProgramFiles(x86)'], 'Typora', 'Typora.exe') : '',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Typora', 'Typora.exe') : '',
  ];
  const exe = await resolveWindowsExecutable('Typora.exe', typoraCandidates);
  if (!exe) {
    throw new Error('Typora.exe not found');
  }
  await new Promise<void>((resolve, reject) => {
    const child = spawn(exe, [absPath], { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

export async function openWithPreferredEditor(
  absPath: string,
  preferred: ExternalEditor,
  options: { useDefault?: boolean } = {},
): Promise<OpenFileResult> {
  const effective: ExternalEditor = options.useDefault ? 'default' : preferred;

  if (effective === 'default' || (process.platform !== 'darwin' && process.platform !== 'win32')) {
    const errText = await shell.openPath(absPath);
    if (errText) {
      throw new ExternalOpenError('OPEN_FAILED', errText, false);
    }
    return { opened: true, usedEditor: 'default' };
  }

  const appName = effective === 'typora' ? 'Typora' : 'Obsidian';
  try {
    if (process.platform === 'darwin') {
      await runMacOpenWithApp(appName, absPath);
    } else {
      await openWithWindowsEditor(effective, absPath);
    }
    return { opened: true, usedEditor: effective };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new ExternalOpenError(
      'EDITOR_NOT_FOUND',
      `${appName} unavailable: ${reason}`,
      true,
    );
  }
}

export function revealInFileManager(absPath: string): void {
  shell.showItemInFolder(absPath);
}
