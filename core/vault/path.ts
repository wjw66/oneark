import fs from 'node:fs';
import path from 'node:path';
export class UiSecurityError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'UiSecurityError';
  }
}

export function resolveVaultFilePath(vaultRoot: string, relPath: string): string {
  const trimmed = relPath.trim();
  if (!vaultRoot || !trimmed) {
    throw new UiSecurityError('INVALID_PATH', '知识库或文件路径无效');
  }

  const realRoot = fs.realpathSync(vaultRoot);
  const absTarget = path.resolve(realRoot, trimmed);
  if (!isPathInside(realRoot, absTarget)) {
    throw new UiSecurityError('PATH_OUT_OF_VAULT', '路径越界，已拦截');
  }
  if (!fs.existsSync(absTarget)) {
    throw new UiSecurityError('FILE_NOT_FOUND', `文件不存在: ${trimmed}`);
  }
  const realTarget = fs.realpathSync(absTarget);
  if (!isPathInside(realRoot, realTarget)) {
    throw new UiSecurityError('PATH_OUT_OF_VAULT', '符号链接指向知识库外部，已拦截');
  }
  return realTarget;
}

export function isPathInside(rootPath: string, candidatePath: string): boolean {
  const rel = path.relative(rootPath, candidatePath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}
