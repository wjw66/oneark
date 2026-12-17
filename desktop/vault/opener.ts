import { execFile } from 'node:child_process';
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

export async function openWithPreferredEditor(
  absPath: string,
  preferred: ExternalEditor,
  options: { useDefault?: boolean } = {},
): Promise<OpenFileResult> {
  const effective: ExternalEditor = options.useDefault ? 'default' : preferred;

  if (effective === 'default' || process.platform !== 'darwin') {
    const errText = await shell.openPath(absPath);
    if (errText) {
      throw new ExternalOpenError('OPEN_FAILED', errText, false);
    }
    return { opened: true, usedEditor: 'default' };
  }

  const appName = effective === 'typora' ? 'Typora' : 'Obsidian';
  try {
    await runMacOpenWithApp(appName, absPath);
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
