import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { StorageError } from '../../storage/errors';
import { resolveVaultFilePath } from '../../vault/path';
/**
 * Pure surgical Markdown block replacement: replaces ONLY lines [startLine, endLine)
 * while preserving the rest of the file and its newline style byte-for-byte.
 */
export function replaceMarkdownBlockLines(params: {
  sourceContent: string;
  startLine: number;
  endLine: number;
  headingLevel?: 2 | 3;
  newTitle?: string;
  newBody: string;
}): string {
  const { sourceContent, startLine, endLine, headingLevel, newTitle, newBody } = params;
  const eol = sourceContent.includes('\r\n') ? '\r\n' : '\n';
  const lines = sourceContent.split(/\r?\n/);

  if (
    !Number.isInteger(startLine) ||
    !Number.isInteger(endLine) ||
    startLine < 0 ||
    endLine <= startLine ||
    endLine > lines.length
  ) {
    throw new StorageError('INVALID_BLOCK_RANGE', '记忆块行范围无效，请刷新页面后重试。');
  }

  const origHeading = lines[startLine];
  if (!/^#{2,3}\s+/.test(origHeading)) {
    throw new StorageError('BLOCK_HEADING_MISMATCH', '目标文档结构已变更，请刷新后再编辑。');
  }

  const prefix =
    headingLevel === 3
      ? '### '
      : headingLevel === 2
        ? '## '
        : (origHeading.match(/^#{2,3}\s+/)?.[0] ?? '## ');
  const finalHeading =
    typeof newTitle === 'string' && newTitle.trim() ? `${prefix}${newTitle.trim()}` : origHeading;

  const trimmedBody = newBody.replace(/\r\n/g, '\n').replace(/\s+$/, '');
  const replacementLines = trimmedBody ? [finalHeading, '', ...trimmedBody.split('\n')] : [finalHeading];

  // Preserve original blank-line spacing before next heading if present.
  const nextLines = [...lines.slice(0, startLine), ...replacementLines, ...lines.slice(endLine)];
  return nextLines.join(eol);
}

/**
 * Atomically writes an updated Markdown block to disk with:
 * 1. In-vault path security guard (resolveVaultFilePath)
 * 2. Optimistic concurrency check on mtimeMs (never silently clobbers external Typora/Agent edits)
 * 3. Atomic .tmp + renameSync write
 */
export function updateMemoryBlockOnDisk(params: {
  vaultRoot: string;
  relPath: string;
  expectedMtimeMs: number;
  expectedHash: string;
  startLine: number;
  endLine: number;
  headingLevel?: 2 | 3;
  newTitle?: string;
  newBody: string;
}): { updatedContent: string; newMtimeMs: number; absPath: string } {
  const absPath = resolveVaultFilePath(params.vaultRoot, params.relPath);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(absPath);
    if (!stat.isFile()) {
      throw new Error('NOT_FILE');
    }
  } catch {
    throw new StorageError('FILE_NOT_FOUND', `找不到记忆文档：${params.relPath}`);
  }

  const original = fs.readFileSync(absPath, 'utf-8');
  const hash = crypto.createHash('sha256').update(original).digest('hex');
  if (stat.mtimeMs !== params.expectedMtimeMs || params.expectedHash !== hash) {
    throw new StorageError('CONFLICT_MODIFIED', '记忆文档已被外部修改，请刷新后比对。');
  }
  const updatedContent = replaceMarkdownBlockLines({
    sourceContent: original,
    startLine: params.startLine,
    endLine: params.endLine,
    headingLevel: params.headingLevel,
    newTitle: params.newTitle,
    newBody: params.newBody,
  });

  const dir = path.dirname(absPath);
  const tmpPath = path.join(dir, `.oneark_mem_${crypto.randomUUID().slice(0, 8)}.tmp`);
  try {
    const history = path.join(params.vaultRoot, '.ark', 'revisions');
    fs.mkdirSync(history, { recursive: true, mode: 0o700 });
    const backup = path.join(history, hash + '.md');
    if (!fs.existsSync(backup)) fs.writeFileSync(backup, original, { flag: 'wx', mode: 0o600 });
    if (fs.readFileSync(backup, 'utf8') !== original) throw new Error('备份校验失败');
    fs.writeFileSync(tmpPath, updatedContent, { flag: 'wx', mode: stat.mode & 0o777 });
    if (fs.readFileSync(absPath, 'utf8') !== original) {
      throw new StorageError('CONFLICT_MODIFIED', '记忆文档已被外部修改，请刷新后比对。');
    }
    fs.renameSync(tmpPath, absPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error.
    }
    if (err instanceof StorageError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new StorageError('MEMORY_WRITE_FAILED', `保存记忆块失败（请检查目录权限）：${msg}`);
  }

  const newStat = fs.statSync(absPath);
  return {
    updatedContent,
    newMtimeMs: newStat.mtimeMs,
    absPath,
  };
}
