import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CreateVaultDocInput,
  CreateVaultFolderInput,
  CreateVaultFolderResult,
  DirectoryContainer,
  FileTypeCode,
  RenameVaultDocInput,
  RenameVaultFolderInput,
  RenameVaultFolderResult,
  RestoreDocRevisionInput,
  SavePastedImageInput,
  SavePastedImageResult,
  SaveVaultDocInput,
  SaveVaultDocResult,
  SemanticRoleCode,
  ToggleDocTaskInput,
  TrashVaultDocResult,
  RemovalPreview,
  VaultRenamedAsset,
  WorkbenchDoc,
} from '../../../contracts';
import { isTextReadableType, IGNORED_DIR_NAMES, inferSemanticRole, resolveFileTypeCode } from '../../vault/codes';
import { buildDynamicContainers, readProfileRoleHints, toDirContainerCode } from '../../vault/catalog';
import { isPathInside, resolveVaultFilePath } from '../../vault/path';
import {
  computeBufferFingerprint,
  computeFileFingerprint,
  deriveTitle,
  normalizeFsIno,
  resolveFileCreatedTimeMs,
} from '../../vault/scanner';
import { StorageError, type DataDb } from '../../storage/data-db';
import type { IndexDb } from '../../storage/index-db';
import { readFavorites, writeFavorites } from '../favorites/store';

export type TrashFileHandler = (absPath: string) => Promise<void>;

export interface SelfWriteRecorder {
  (assetId: string, fingerprint: string, sha256: string): void;
}

const MAX_PASTED_IMAGE_BYTES = 20 * 1024 * 1024;
const EDITABLE_DOC_TYPES = new Set<FileTypeCode>(['md', 'txt', 'note']);

function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function renameWithRetrySync(src: string, dest: string): void {
  const retryCodes = new Set(['EPERM', 'EACCES', 'EBUSY']);
  let lastErr: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code ?? '';
      if (!retryCodes.has(code) || attempt === 4) throw err;
      const waitUntil = Date.now() + 25 * (attempt + 1);
      while (Date.now() < waitUntil) {
        // Brief synchronous backoff for Windows Defender / file indexers
      }
    }
  }
  throw lastErr;
}

function sanitizeSingleName(rawName: string, kindLabel: string): string {
  const trimmed = rawName.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') {
    throw new StorageError('INVALID_FILE_NAME', `${kindLabel}名称不能为空。`);
  }
  if (/[/\\<>:"|?*\x00-\x1f]/.test(trimmed) || /[. ]$/.test(trimmed)) {
    throw new StorageError('INVALID_FILE_NAME', `${kindLabel}名称包含系统不支持的特殊字符。`);
  }
  if (trimmed.startsWith('.') || IGNORED_DIR_NAMES.has(trimmed)) {
    throw new StorageError('FORBIDDEN_SYSTEM_PATH', `不支持创建或命名为隐藏/系统保留${kindLabel}。`);
  }
  return trimmed;
}

function normalizeVaultRelDir(rawDir: string | undefined): string {
  if (!rawDir) return '';
  const cleaned = rawDir.trim().replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned || cleaned === '__root__') return '';
  const parts = cleaned.split('/');
  for (const seg of parts) {
    if (!seg || seg === '.' || seg === '..') {
      throw new StorageError('PATH_OUT_OF_VAULT', '目录路径越界或包含非法分段。');
    }
    if (/[\x00-\x1f]/.test(seg)) {
      throw new StorageError('INVALID_PATH', '目录路径包含非法控制字符。');
    }
    if (seg.startsWith('.') || IGNORED_DIR_NAMES.has(seg)) {
      throw new StorageError('FORBIDDEN_SYSTEM_PATH', `禁止操作系统保留目录：${seg}`);
    }
  }
  return parts.join('/');
}

function ensureSafeInVaultDir(realVaultRoot: string, relDir: string, createIfMissing: boolean): string {
  if (!relDir) return realVaultRoot;
  const segments = relDir.split('/');
  let current = realVaultRoot;
  for (const seg of segments) {
    const next = path.join(current, seg);
    if (!isPathInside(realVaultRoot, next)) {
      throw new StorageError('PATH_OUT_OF_VAULT', '目标目录超出知识库边界。');
    }
    const stat = fs.lstatSync(next, { throwIfNoEntry: false });
    if (stat) {
      if (stat.isSymbolicLink()) {
        const realNext = fs.realpathSync(next);
        if (!isPathInside(realVaultRoot, realNext)) {
          throw new StorageError('PATH_OUT_OF_VAULT', '符号链接指向知识库外部，已拦截。');
        }
        if (!fs.statSync(realNext).isDirectory()) {
          throw new StorageError('NOT_A_DIRECTORY', `目标路径不是文件夹：${relDir}`);
        }
      } else if (!stat.isDirectory()) {
        throw new StorageError('NOT_A_DIRECTORY', `目标路径已被同名文件占用：${relDir}`);
      }
    } else if (createIfMissing) {
      fs.mkdirSync(next, { recursive: true });
    }
    current = next;
  }
  const realFinal = fs.existsSync(current) ? fs.realpathSync(current) : current;
  if (realFinal !== realVaultRoot && !isPathInside(realVaultRoot, realFinal)) {
    throw new StorageError('PATH_OUT_OF_VAULT', '目标目录超出知识库边界。');
  }
  return current;
}

function writeRevisionSnapshot(arkDir: string, content: string, hash: string): void {
  if (!arkDir || !content) return;
  if (!/^[0-9a-f]{64}$/.test(hash)) return;
  const revDir = path.join(arkDir, 'revisions');
  fs.mkdirSync(revDir, { recursive: true, mode: 0o700 });
  const targetPath = path.join(revDir, `${hash}.md`);
  if (fs.existsSync(targetPath)) return;
  const tmpPath = path.join(revDir, `.rev_${crypto.randomUUID().slice(0, 8)}.tmp`);
  try {
    fs.writeFileSync(tmpPath, content, { flag: 'wx', mode: 0o600 });
    renameWithRetrySync(tmpPath, targetPath);
  } catch (err) {
    fs.rmSync(tmpPath, { force: true });
    if (!fs.existsSync(targetPath)) throw err;
  }
  if (fs.readFileSync(targetPath, 'utf8') !== content) {
    throw new StorageError('REVISION_BACKUP_FAILED', '修订快照校验失败，已中止写入以保护原件。');
  }
}

/**
 * Surgically toggles the N-th GFM task list item outside YAML frontmatter and fenced code blocks,
 * preserving CRLF/LF line endings and all surrounding characters byte-for-byte.
 */
export function toggleMarkdownTaskLine(source: string, taskIndex: number, checked: boolean): string {
  if (!Number.isInteger(taskIndex) || taskIndex < 0) {
    throw new StorageError('INVALID_TASK_INDEX', '任务项序号无效。');
  }
  const tokens = source.match(/[^\r\n]*(\r\n|\n|$)/g) ?? [];
  // Remove trailing empty regex match at end-of-string
  if (tokens.length > 0 && tokens[tokens.length - 1] === '') {
    tokens.pop();
  }

  let inFrontmatter = false;
  let frontmatterChecked = false;
  let activeFence: { char: string; len: number } | null = null;
  let currentTaskIdx = 0;
  let toggled = false;

  const updatedTokens = tokens.map((fullToken, lineIdx) => {
    const eolMatch = /(\r\n|\n)$/.exec(fullToken);
    const eol = eolMatch ? eolMatch[1] : '';
    const line = eol ? fullToken.slice(0, -eol.length) : fullToken;

    if (!frontmatterChecked) {
      frontmatterChecked = true;
      if (lineIdx === 0 && /^---[ \t]*$/.test(line)) {
        inFrontmatter = true;
        return fullToken;
      }
    } else if (inFrontmatter) {
      if (/^(?:---|\.\.\.)[ \t]*$/.test(line)) {
        inFrontmatter = false;
      }
      return fullToken;
    }

    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const rest = fenceMatch[2];
      const char = marker[0];
      if (!activeFence) {
        if (char === '~' || !rest.includes('`')) {
          activeFence = { char, len: marker.length };
          return fullToken;
        }
      } else if (activeFence.char === char && marker.length >= activeFence.len && /^[ \t]*$/.test(rest)) {
        activeFence = null;
        return fullToken;
      }
    }
    if (activeFence) return fullToken;

    const taskMatch = /^(\s*(?:[-+*]|\d+[.)])\s+\[)([ xX])(\](?:\s.*|$))$/.exec(line);
    if (!taskMatch) return fullToken;

    if (currentTaskIdx === taskIndex) {
      toggled = true;
      currentTaskIdx += 1;
      return `${taskMatch[1]}${checked ? 'x' : ' '}${taskMatch[3]}${eol}`;
    }
    currentTaskIdx += 1;
    return fullToken;
  });

  if (!toggled) {
    throw new StorageError('TASK_ITEM_NOT_FOUND', '未找到对应的任务复选框，文档可能已更新，请刷新后重试。');
  }
  return updatedTokens.join('');
}

function detectImageTypeFromBuffer(buf: Buffer, declaredMime?: string): { ext: string; mime: string } {
  if (buf.byteLength < 8) {
    throw new StorageError('UNSUPPORTED_IMAGE_TYPE', '剪贴板图片数据无效或已损坏。');
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { ext: 'png', mime: 'image/png' };
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  // GIF: GIF87a / GIF89a
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
    return { ext: 'gif', mime: 'image/gif' };
  }
  // WebP: RIFF....WEBP
  if (
    buf.byteLength >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  throw new StorageError(
    'UNSUPPORTED_IMAGE_TYPE',
    `仅支持粘贴 PNG / JPEG / WebP / GIF 位图（收到：${declaredMime || '未知格式'}）。`,
  );
}

function formatPasteTimestamp(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(
    now.getMinutes(),
  )}${pad(now.getSeconds())}`;
}

export class DocumentEditorService {
  constructor(
    private readonly vaultPath: string,
    private readonly arkDir: string,
    private readonly dataDb: DataDb,
    private readonly indexDb: IndexDb,
    private readonly isReadOnly: () => boolean,
    private readonly onSelfWrite?: SelfWriteRecorder,
  ) {}

  private ensureWritable(): void {
    if (this.dataDb.getMode() === 'real' && this.isReadOnly()) {
      throw new StorageError('VAULT_READ_ONLY', '当前知识库处于只读权限，无法新建或修改文档。');
    }
  }

  private resolveRealVaultRoot(): string {
    if (!this.vaultPath) {
      throw new StorageError('WORKSPACE_NOT_OPEN', '尚未挂载知识库。');
    }
    return fs.realpathSync(this.vaultPath);
  }

  private resolveContainerClassification(relPath: string): {
    topDir: string;
    containerCode: string;
    containerLabel: string;
    semanticRole: SemanticRoleCode;
  } {
    const topDir = relPath.includes('/') ? relPath.split('/')[0] : '';
    const containerCode = toDirContainerCode(topDir);
    if (!topDir) {
      return {
        topDir: '',
        containerCode: 'root',
        containerLabel: '',
        semanticRole: 'root',
      };
    }
    const overrides = this.dataDb.getSetting<Record<string, SemanticRoleCode>>('container_roles') ?? {};
    if (overrides[containerCode]) {
      return {
        topDir,
        containerCode,
        containerLabel: topDir,
        semanticRole: overrides[containerCode],
      };
    }
    if (this.dataDb.getMode() === 'real' && this.vaultPath) {
      const hints = readProfileRoleHints(this.vaultPath);
      if (hints.byTopDir.has(topDir)) {
        return {
          topDir,
          containerCode,
          containerLabel: topDir,
          semanticRole: hints.byTopDir.get(topDir)!,
        };
      }
    }
    return {
      topDir,
      containerCode,
      containerLabel: topDir,
      semanticRole: inferSemanticRole(topDir),
    };
  }

  private refreshContainersCache(): DirectoryContainer[] {
    if (this.dataDb.getMode() !== 'real' || !this.vaultPath) {
      return this.dataDb.getContainersCache();
    }
    const realVault = this.resolveRealVaultRoot();
    const entries = fs.readdirSync(realVault, { withFileTypes: true });
    const topLevelDirs: string[] = [];
    for (const ent of entries) {
      if (ent.name.startsWith('.') || IGNORED_DIR_NAMES.has(ent.name)) continue;
      const abs = path.join(realVault, ent.name);
      try {
        if (ent.isSymbolicLink()) {
          const realTarget = fs.realpathSync(abs);
          if (!isPathInside(realVault, realTarget) || !fs.statSync(realTarget).isDirectory()) continue;
          topLevelDirs.push(ent.name);
        } else if (ent.isDirectory()) {
          topLevelDirs.push(ent.name);
        }
      } catch {
        // Ignore unreadable top-level entry
      }
    }
    topLevelDirs.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
    this.dataDb.setSetting('top_level_dirs', topLevelDirs);
    const roleOverrides = this.dataDb.getSetting<Record<string, SemanticRoleCode>>('container_roles') ?? {};
    const containers = buildDynamicContainers({
      vaultRoot: realVault,
      topLevelDirs,
      roleOverrides,
      countsByContainer: this.dataDb.getContainerCounts(),
    });
    this.dataDb.saveContainersCache(containers);
    return containers;
  }

  private syncFavoritesOnRename(
    renamedList: Array<{ assetId: string; oldRelPath: string; newRelPath: string; oldTitle: string; newTitle: string }>,
  ): void {
    if (this.dataDb.getMode() !== 'real' || !this.vaultPath || !renamedList.length) return;
    const favFile = path.join(this.vaultPath, '.oneark-favorites.json');
    if (!fs.existsSync(favFile)) return;
    try {
      const snap = readFavorites(this.vaultPath);
      if (!snap.items.length) return;
      const byId = new Map(renamedList.map((r) => [r.assetId, r]));
      const byOldPath = new Map(renamedList.map((r) => [r.oldRelPath, r]));
      let touched = false;
      const nextItems = snap.items.map((item) => {
        if (item.kind !== 'document') return item;
        const match = byId.get(item.assetId) ?? byOldPath.get(item.relPath);
        if (!match) return item;
        touched = true;
        return {
          ...item,
          relPath: match.newRelPath,
          title: item.title === match.oldTitle ? match.newTitle : item.title,
        };
      });
      if (touched) {
        writeFavorites(
          this.vaultPath,
          {
            revision: snap.revision,
            folders: snap.folders,
            items: nextItems,
          },
          this.dataDb,
        );
      }
    } catch {
      // Do not fail a completed disk rename if favorites JSON has manual merge conflict
    }
  }

  createVaultFolder(input: CreateVaultFolderInput): CreateVaultFolderResult {
    this.ensureWritable();
    const parentRel = normalizeVaultRelDir(input.parentRelPath);
    const folderName = sanitizeSingleName(String(input.folderName ?? ''), '文件夹');
    const targetRelPath = parentRel ? `${parentRel}/${folderName}` : folderName;

    if (this.dataDb.getMode() === 'real') {
      const realVault = this.resolveRealVaultRoot();
      const parentAbs = ensureSafeInVaultDir(realVault, parentRel, true);
      const targetAbs = path.join(parentAbs, folderName);
      if (!isPathInside(realVault, targetAbs)) {
        throw new StorageError('PATH_OUT_OF_VAULT', '目标文件夹超出知识库边界。');
      }
      if (fs.existsSync(targetAbs)) {
        throw new StorageError('FILE_ALREADY_EXISTS', `同名文件或文件夹已存在：${folderName}`);
      }
      fs.mkdirSync(targetAbs, { recursive: false });
    }

    const containers = this.refreshContainersCache();
    return { relPath: targetRelPath, containers };
  }

  createVaultDoc(input: CreateVaultDocInput): WorkbenchDoc {
    this.ensureWritable();
    const dirRel = normalizeVaultRelDir(input.dirRelPath);
    const requestedExt: 'md' | 'txt' = input.ext === 'txt' ? 'txt' : 'md';
    const rawName = sanitizeSingleName(String(input.fileName ?? ''), '文档');

    const dotExt = `.${requestedExt}`;
    const existingExt = path.extname(rawName).toLowerCase();
    let stem = rawName;
    let finalExt: 'md' | 'txt' = requestedExt;
    if (existingExt === '.md' || existingExt === '.markdown') {
      stem = rawName.slice(0, rawName.length - existingExt.length).trim() || rawName;
      finalExt = 'md';
    } else if (existingExt === '.txt') {
      stem = rawName.slice(0, rawName.length - existingExt.length).trim() || rawName;
      finalExt = 'txt';
    } else if (!input.ext && existingExt) {
      throw new StorageError('UNSUPPORTED_EDIT_TYPE', '当前仅支持新建 Markdown（.md）与纯文本（.txt）文档。');
    } else if (rawName.toLowerCase().endsWith(dotExt)) {
      stem = rawName.slice(0, rawName.length - dotExt.length).trim() || rawName;
    }

    stem = sanitizeSingleName(stem, '文档');
    const initialBody = typeof input.initialBody === 'string' ? input.initialBody : '';
    const autoRename = Boolean(input.autoRename);
    const mode = this.dataDb.getMode();

    if (mode === 'demo') {
      const existingPaths = new Set(
        this.dataDb.assets.listAllActiveAssets().map((a) => a.relPath.toLowerCase()),
      );
      let candidateName = `${stem}.${finalExt}`;
      let candidateRel = dirRel ? `${dirRel}/${candidateName}` : candidateName;
      if (existingPaths.has(candidateRel.toLowerCase())) {
        if (!autoRename) {
          throw new StorageError('FILE_ALREADY_EXISTS', `同名文档已存在：${candidateName}`);
        }
        let suffix = 2;
        while (suffix < 1000) {
          candidateName = `${stem} ${suffix}.${finalExt}`;
          candidateRel = dirRel ? `${dirRel}/${candidateName}` : candidateName;
          if (!existingPaths.has(candidateRel.toLowerCase())) break;
          suffix += 1;
        }
      }
      const buf = Buffer.from(initialBody, 'utf8');
      const nowMs = Date.now();
      const fingerprint = computeBufferFingerprint(buf);
      const cls = this.resolveContainerClassification(candidateRel);
      const assetId = `ast_${crypto.randomUUID()}`;
      const title = deriveTitle(candidateName, `.${finalExt}`);
      const created = this.dataDb.assets.insertCreatedAsset({
        assetId,
        relPath: candidateRel,
        title,
        containerCode: cls.containerCode,
        containerLabel: cls.containerLabel,
        semanticRole: cls.semanticRole,
        fileTypeCode: finalExt,
        sizeBytes: buf.byteLength,
        mtimeMs: nowMs,
        fsIno: '',
        fingerprint,
        body: initialBody,
        firstSeenAt: new Date(nowMs).toISOString(),
        readStatus: 'read',
      });
      this.indexDb.upsertDocument({
        assetId: created.assetId,
        relPath: created.relPath,
        title: created.title,
        fileType: created.fileTypeCode,
        category: created.containerCode,
        sizeBytes: created.sizeBytes,
        mtimeMs: created.mtimeMs,
        contentHash: sha256Text(initialBody),
        body: initialBody,
      });
      return created;
    }

    const realVault = this.resolveRealVaultRoot();
    const targetDirAbs = ensureSafeInVaultDir(realVault, dirRel, true);

    let candidateName = `${stem}.${finalExt}`;
    let targetAbs = path.join(targetDirAbs, candidateName);
    if (fs.existsSync(targetAbs)) {
      if (!autoRename) {
        throw new StorageError('FILE_ALREADY_EXISTS', `同名文档已存在：${candidateName}`);
      }
      let suffix = 2;
      while (suffix < 1000) {
        candidateName = `${stem} ${suffix}.${finalExt}`;
        targetAbs = path.join(targetDirAbs, candidateName);
        if (!fs.existsSync(targetAbs)) break;
        suffix += 1;
      }
      if (fs.existsSync(targetAbs)) {
        throw new StorageError('FILE_ALREADY_EXISTS', `同名文档过多，请更换名称：${stem}`);
      }
    }

    if (!isPathInside(realVault, targetAbs)) {
      throw new StorageError('PATH_OUT_OF_VAULT', '目标路径超出知识库边界。');
    }

    fs.writeFileSync(targetAbs, initialBody, { encoding: 'utf8', flag: 'wx' });
    const stat = fs.statSync(targetAbs);
    const buf = Buffer.from(initialBody, 'utf8');
    const fingerprint = computeBufferFingerprint(buf);
    const sha256 = sha256Text(initialBody);
    const relPath = dirRel ? `${dirRel}/${candidateName}` : candidateName;
    const cls = this.resolveContainerClassification(relPath);
    const title = deriveTitle(candidateName, `.${finalExt}`);
    const createdMs = resolveFileCreatedTimeMs({
      fileName: candidateName,
      fileTypeCode: finalExt,
      body: initialBody,
      birthtimeMs: stat.birthtimeMs,
      mtimeMs: stat.mtimeMs,
    });
    const assetId = `ast_${crypto.randomUUID()}`;
    const created = this.dataDb.assets.insertCreatedAsset({
      assetId,
      relPath,
      title,
      containerCode: cls.containerCode,
      containerLabel: cls.containerLabel,
      semanticRole: cls.semanticRole,
      fileTypeCode: finalExt,
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
      fsIno: normalizeFsIno(stat.ino),
      fingerprint,
      body: initialBody,
      firstSeenAt: new Date(createdMs).toISOString(),
      readStatus: 'read',
    });

    this.indexDb.upsertDocument({
      assetId: created.assetId,
      relPath: created.relPath,
      title: created.title,
      fileType: created.fileTypeCode,
      category: created.containerCode,
      sizeBytes: created.sizeBytes,
      mtimeMs: created.mtimeMs,
      contentHash: sha256,
      body: initialBody,
    });

    this.refreshContainersCache();
    this.onSelfWrite?.(created.assetId, fingerprint, sha256);
    return created;
  }

  saveVaultDoc(input: SaveVaultDocInput): SaveVaultDocResult {
    this.ensureWritable();
    const assetId = String(input.assetId ?? '').trim();
    if (!assetId) {
      throw new StorageError('INVALID_ASSET_ID', '缺少文档标识。');
    }
    const existing = this.dataDb.assets.getActiveAssetById(assetId);
    if (!existing) {
      throw new StorageError('FILE_NOT_FOUND', '文档不存在或已被移入废纸篓。');
    }
    if (!EDITABLE_DOC_TYPES.has(existing.fileTypeCode)) {
      throw new StorageError('UNSUPPORTED_EDIT_TYPE', '当前格式仅支持只读预览，不支持文本编辑保存。');
    }

    const nextContent = typeof input.content === 'string' ? input.content : '';
    const nextSha = sha256Text(nextContent);
    const mode = this.dataDb.getMode();

    // Demo workspace or inbox DB-only asset without physical vault file
    if (mode === 'demo' || existing.relPath.startsWith('.ark/')) {
      const currentBody = existing.body ?? '';
      const currentHash = sha256Text(currentBody);
      if (!input.forceOverwrite && input.expectedHash && input.expectedHash !== currentHash) {
        const currentDoc = this.dataDb.listDocs(true, [assetId])[0]!;
        return {
          saved: false,
          doc: currentDoc,
          sha256: currentHash,
          sessionBaselineHash: input.sessionBaselineHash || currentHash,
          conflict: {
            diskContent: currentBody,
            diskMtimeMs: existing.mtimeMs,
            diskHash: currentHash,
          },
        };
      }
      const baselineHash = input.sessionBaselineHash || currentHash;
      if (this.arkDir && currentBody && (input.forceOverwrite || !input.sessionBaselineHash || input.sessionBaselineHash === currentHash)) {
        writeRevisionSnapshot(this.arkDir, currentBody, currentHash);
      }
      if (existing.relPath.startsWith('.ark/') && mode === 'real' && this.vaultPath) {
        const absInbox = resolveVaultFilePath(this.vaultPath, existing.relPath);
        const dir = path.dirname(absInbox);
        const tmp = path.join(dir, `.oneark_ed_${crypto.randomUUID().slice(0, 8)}.tmp`);
        try {
          fs.writeFileSync(tmp, nextContent, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
          renameWithRetrySync(tmp, absInbox);
        } finally {
          fs.rmSync(tmp, { force: true });
        }
      }
      const buf = Buffer.from(nextContent, 'utf8');
      const fingerprint = computeBufferFingerprint(buf);
      const nowMs = Date.now();
      const updated = this.dataDb.assets.updateEditedAsset({
        assetId,
        body: nextContent,
        sizeBytes: buf.byteLength,
        mtimeMs: nowMs,
        fsIno: existing.fsIno,
        fingerprint,
      });
      if (!updated) throw new StorageError('FILE_NOT_FOUND', '保存后无法读取文档记录。');
      this.indexDb.upsertDocument({
        assetId: updated.assetId,
        relPath: updated.relPath,
        title: updated.title,
        fileType: updated.fileTypeCode,
        category: updated.containerCode,
        sizeBytes: updated.sizeBytes,
        mtimeMs: updated.mtimeMs,
        contentHash: nextSha,
        body: nextContent,
      });
      this.onSelfWrite?.(assetId, fingerprint, nextSha);
      return {
        saved: true,
        doc: updated,
        sha256: nextSha,
        sessionBaselineHash: baselineHash,
      };
    }

    const absPath = resolveVaultFilePath(this.vaultPath, existing.relPath);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(absPath);
      if (!stat.isFile()) throw new Error('NOT_FILE');
    } catch {
      throw new StorageError('FILE_NOT_FOUND', `磁盘上找不到原文件：${existing.relPath}`);
    }

    const diskContent = fs.readFileSync(absPath, 'utf8');
    const diskHash = sha256Text(diskContent);

    if (!input.forceOverwrite) {
      const hashConflict = Boolean(input.expectedHash && input.expectedHash !== diskHash);
      const mtimeConflict =
        !input.expectedHash &&
        typeof input.expectedMtimeMs === 'number' &&
        Math.abs(stat.mtimeMs - input.expectedMtimeMs) > 1 &&
        diskHash !== nextSha;
      if (hashConflict || mtimeConflict) {
        const currentDoc = this.dataDb.listDocs(true, [assetId])[0]!;
        return {
          saved: false,
          doc: currentDoc,
          sha256: diskHash,
          sessionBaselineHash: input.sessionBaselineHash || diskHash,
          conflict: {
            diskContent,
            diskMtimeMs: stat.mtimeMs,
            diskHash,
          },
        };
      }
    }

    const sessionBaselineHash = input.sessionBaselineHash || diskHash;

    // Session-level deduplicated backup:
    // - First write of a session (no sessionBaselineHash or diskHash === sessionBaselineHash): back up initial baseline once.
    // - forceOverwrite: ALWAYS back up the external disk version before overwriting it!
    if (
      diskContent &&
      (input.forceOverwrite || !input.sessionBaselineHash || input.sessionBaselineHash === diskHash)
    ) {
      writeRevisionSnapshot(this.arkDir, diskContent, diskHash);
    }

    // No-op fast path if bytes on disk already match
    if (diskContent === nextContent) {
      const buf = Buffer.from(nextContent, 'utf8');
      const fp = computeBufferFingerprint(buf);
      const doc =
        this.dataDb.assets.updateEditedAsset({
          assetId,
          body: nextContent,
          sizeBytes: stat.size,
          mtimeMs: stat.mtimeMs,
          fsIno: normalizeFsIno(stat.ino),
          fingerprint: fp,
        }) ?? this.dataDb.listDocs(true, [assetId])[0]!;
      this.onSelfWrite?.(assetId, fp, nextSha);
      return {
        saved: true,
        doc,
        sha256: nextSha,
        sessionBaselineHash,
      };
    }

    const dir = path.dirname(absPath);
    const tmpPath = path.join(dir, `.oneark_doc_${crypto.randomUUID().slice(0, 8)}.tmp`);
    try {
      fs.writeFileSync(tmpPath, nextContent, {
        encoding: 'utf8',
        flag: 'wx',
        mode: stat.mode & 0o777,
      });
      // Re-verify disk was not altered between initial read and atomic rename unless forceOverwrite
      if (!input.forceOverwrite) {
        const latestDisk = fs.readFileSync(absPath, 'utf8');
        if (latestDisk !== diskContent) {
          const latestStat = fs.statSync(absPath);
          const latestHash = sha256Text(latestDisk);
          const currentDoc = this.dataDb.listDocs(true, [assetId])[0]!;
          return {
            saved: false,
            doc: currentDoc,
            sha256: latestHash,
            sessionBaselineHash,
            conflict: {
              diskContent: latestDisk,
              diskMtimeMs: latestStat.mtimeMs,
              diskHash: latestHash,
            },
          };
        }
      }
      renameWithRetrySync(tmpPath, absPath);
    } finally {
      fs.rmSync(tmpPath, { force: true });
    }

    const newStat = fs.statSync(absPath);
    const nextBuf = Buffer.from(nextContent, 'utf8');
    const nextFingerprint = computeBufferFingerprint(nextBuf);
    const updatedDoc = this.dataDb.assets.updateEditedAsset({
      assetId,
      body: nextContent,
      sizeBytes: newStat.size,
      mtimeMs: newStat.mtimeMs,
      fsIno: normalizeFsIno(newStat.ino),
      fingerprint: nextFingerprint,
    });
    if (!updatedDoc) {
      throw new StorageError('FILE_NOT_FOUND', '保存后无法读取文档记录。');
    }

    this.indexDb.upsertDocument({
      assetId: updatedDoc.assetId,
      relPath: updatedDoc.relPath,
      title: updatedDoc.title,
      fileType: updatedDoc.fileTypeCode,
      category: updatedDoc.containerCode,
      sizeBytes: updatedDoc.sizeBytes,
      mtimeMs: updatedDoc.mtimeMs,
      contentHash: nextSha,
      body: nextContent,
    });

    this.onSelfWrite?.(assetId, nextFingerprint, nextSha);
    return {
      saved: true,
      doc: updatedDoc,
      sha256: nextSha,
      sessionBaselineHash,
    };
  }

  restoreDocRevision(input: RestoreDocRevisionInput): SaveVaultDocResult {
    this.ensureWritable();
    const assetId = String(input.assetId ?? '').trim();
    const revHash = String(input.revisionHash ?? '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(revHash)) {
      throw new StorageError('INVALID_REVISION_HASH', '修订版本摘要无效。');
    }
    const revPath = path.join(this.arkDir, 'revisions', `${revHash}.md`);
    if (!fs.existsSync(revPath)) {
      throw new StorageError('REVISION_NOT_FOUND', '未找到本次编辑前的历史快照文件。');
    }
    const restoredContent = fs.readFileSync(revPath, 'utf8');
    return this.saveVaultDoc({
      assetId,
      content: restoredContent,
      forceOverwrite: true,
      sessionBaselineHash: revHash,
    });
  }

  toggleDocTask(input: ToggleDocTaskInput): SaveVaultDocResult {
    this.ensureWritable();
    const assetId = String(input.assetId ?? '').trim();
    const existing = this.dataDb.assets.getActiveAssetById(assetId);
    if (!existing) {
      throw new StorageError('FILE_NOT_FOUND', '文档不存在或已被移入废纸篓。');
    }
    let currentContent: string;
    if (this.dataDb.getMode() === 'real' && !existing.relPath.startsWith('.ark/')) {
      const absPath = resolveVaultFilePath(this.vaultPath, existing.relPath);
      currentContent = fs.readFileSync(absPath, 'utf8');
    } else {
      currentContent = existing.body ?? '';
    }
    const currentHash = sha256Text(currentContent);
    if (input.expectedHash && input.expectedHash !== currentHash) {
      const currentDoc = this.dataDb.listDocs(true, [assetId])[0]!;
      return {
        saved: false,
        doc: currentDoc,
        sha256: currentHash,
        sessionBaselineHash: currentHash,
        conflict: {
          diskContent: currentContent,
          diskMtimeMs: existing.mtimeMs,
          diskHash: currentHash,
        },
      };
    }

    const updatedContent = toggleMarkdownTaskLine(
      currentContent,
      Number(input.taskIndex),
      Boolean(input.checked),
    );
    return this.saveVaultDoc({
      assetId,
      content: updatedContent,
      expectedHash: currentHash,
      sessionBaselineHash: currentHash,
    });
  }

  renameVaultDoc(input: RenameVaultDocInput): WorkbenchDoc {
    this.ensureWritable();
    const assetId = String(input.assetId ?? '').trim();
    const existing = this.dataDb.assets.getActiveAssetById(assetId);
    if (!existing) {
      throw new StorageError('FILE_NOT_FOUND', '找不到需要重命名的文档。');
    }
    if (existing.isInbox || existing.relPath.startsWith('.ark/')) {
      throw new StorageError('FORBIDDEN_SYSTEM_PATH', '随手记内部条目不支持直接重命名路径。');
    }

    const oldDir = existing.relPath.includes('/')
      ? existing.relPath.slice(0, existing.relPath.lastIndexOf('/'))
      : '';
    const targetDir =
      input.targetDirRelPath !== undefined ? normalizeVaultRelDir(input.targetDirRelPath) : oldDir;

    const oldExt = path.extname(existing.relPath);
    let cleanNewName = sanitizeSingleName(String(input.newName ?? ''), '文档');
    if (!path.extname(cleanNewName) && oldExt) {
      cleanNewName = `${cleanNewName}${oldExt}`;
    }
    const newExtLower = path.extname(cleanNewName).toLowerCase();
    const resolvedType = resolveFileTypeCode(newExtLower);
    if (!resolvedType || resolvedType !== existing.fileTypeCode) {
      throw new StorageError(
        'EXTENSION_CHANGE_FORBIDDEN',
        `为保护文档解析类型，请保留原扩展名（${oldExt || existing.fileTypeCode}）。`,
      );
    }

    const newRelPath = targetDir ? `${targetDir}/${cleanNewName}` : cleanNewName;
    if (newRelPath === existing.relPath) {
      return this.dataDb.listDocs(false, [assetId])[0]!;
    }

    const isCaseOnlyRename = newRelPath.toLowerCase() === existing.relPath.toLowerCase();
    const newTitle = deriveTitle(cleanNewName, path.extname(cleanNewName));
    const cls = this.resolveContainerClassification(newRelPath);
    let nextMtimeMs: number | undefined;
    let nextFsIno: string | undefined;

    if (this.dataDb.getMode() === 'demo') {
      const collision = this.dataDb.assets
        .listAllActiveAssets()
        .find((a) => a.assetId !== assetId && a.relPath.toLowerCase() === newRelPath.toLowerCase());
      if (collision) {
        throw new StorageError('FILE_ALREADY_EXISTS', `同名文档已存在：${cleanNewName}`);
      }
    } else {
      const realVault = this.resolveRealVaultRoot();
      const srcAbs = resolveVaultFilePath(realVault, existing.relPath);
      const destDirAbs = ensureSafeInVaultDir(realVault, targetDir, true);
      const destAbs = path.join(destDirAbs, cleanNewName);
      if (!isPathInside(realVault, destAbs)) {
        throw new StorageError('PATH_OUT_OF_VAULT', '重命名目标超出知识库边界。');
      }

      if (isCaseOnlyRename) {
        const tmpAbs = path.join(destDirAbs, `.oneark_case_${crypto.randomUUID().slice(0, 8)}_${cleanNewName}`);
        renameWithRetrySync(srcAbs, tmpAbs);
        renameWithRetrySync(tmpAbs, destAbs);
      } else {
        if (fs.existsSync(destAbs)) {
          throw new StorageError('FILE_ALREADY_EXISTS', `同名文档已存在：${cleanNewName}`);
        }
        renameWithRetrySync(srcAbs, destAbs);
      }

      const stat = fs.statSync(destAbs);
      nextMtimeMs = stat.mtimeMs;
      nextFsIno = normalizeFsIno(stat.ino);
    }

    this.dataDb.assets.renameAssetsBatch([
      {
        assetId,
        newRelPath,
        newTitle,
        containerCode: cls.containerCode,
        containerLabel: cls.containerLabel,
        semanticRole: cls.semanticRole,
        mtimeMs: nextMtimeMs,
        fsIno: nextFsIno,
      },
    ]);

    const bodyForIndex =
      this.dataDb.getMode() === 'real' && (existing.fileTypeCode === 'md' || existing.fileTypeCode === 'txt')
        ? fs.readFileSync(resolveVaultFilePath(this.vaultPath, newRelPath), 'utf8')
        : existing.body;

    this.indexDb.upsertDocument({
      assetId,
      relPath: newRelPath,
      title: newTitle,
      fileType: existing.fileTypeCode,
      category: cls.containerCode,
      sizeBytes: existing.sizeBytes,
      mtimeMs: nextMtimeMs ?? existing.mtimeMs,
      body: bodyForIndex,
    });

    this.syncFavoritesOnRename([
      {
        assetId,
        oldRelPath: existing.relPath,
        newRelPath,
        oldTitle: existing.title,
        newTitle,
      },
    ]);

    this.refreshContainersCache();
    this.onSelfWrite?.(assetId, existing.fingerprint, sha256Text(bodyForIndex || ''));
    return this.dataDb.listDocs(false, [assetId])[0]!;
  }

  renameVaultFolder(input: RenameVaultFolderInput): RenameVaultFolderResult {
    this.ensureWritable();
    const oldRelPath = normalizeVaultRelDir(input.folderRelPath);
    if (!oldRelPath) {
      throw new StorageError('INVALID_PATH', '知识库根目录不支持重命名。');
    }
    const newFolderName = sanitizeSingleName(String(input.newFolderName ?? ''), '文件夹');
    const parentDir = oldRelPath.includes('/') ? oldRelPath.slice(0, oldRelPath.lastIndexOf('/')) : '';
    const newRelPath = parentDir ? `${parentDir}/${newFolderName}` : newFolderName;

    if (newRelPath === oldRelPath) {
      return {
        oldRelPath,
        newRelPath,
        movedCount: 0,
        renamed: [],
        containers: this.refreshContainersCache(),
      };
    }

    const isCaseOnly = newRelPath.toLowerCase() === oldRelPath.toLowerCase();

    if (this.dataDb.getMode() === 'real') {
      const realVault = this.resolveRealVaultRoot();
      const srcAbs = ensureSafeInVaultDir(realVault, oldRelPath, false);
      if (!fs.existsSync(srcAbs)) {
        throw new StorageError('FILE_NOT_FOUND', `找不到文件夹：${oldRelPath}`);
      }
      const parentAbs = ensureSafeInVaultDir(realVault, parentDir, false);
      const destAbs = path.join(parentAbs, newFolderName);
      if (!isPathInside(realVault, destAbs)) {
        throw new StorageError('PATH_OUT_OF_VAULT', '重命名目标超出知识库边界。');
      }
      if (isCaseOnly) {
        const tmpAbs = path.join(parentAbs, `.oneark_dir_case_${crypto.randomUUID().slice(0, 8)}`);
        renameWithRetrySync(srcAbs, tmpAbs);
        renameWithRetrySync(tmpAbs, destAbs);
      } else {
        if (fs.existsSync(destAbs)) {
          throw new StorageError('FILE_ALREADY_EXISTS', `同名文件夹已存在：${newFolderName}`);
        }
        renameWithRetrySync(srcAbs, destAbs);
      }
    }

    const prefix = `${oldRelPath}/`;
    const affected = this.dataDb.assets
      .listAllActiveAssets()
      .filter((a) => !a.isInbox && a.relPath.startsWith(prefix));

    const batchEntries: Parameters<DataDb['assets']['renameAssetsBatch']>[0] = [];
    const renamed: VaultRenamedAsset[] = [];
    const favUpdates: Array<{
      assetId: string;
      oldRelPath: string;
      newRelPath: string;
      oldTitle: string;
      newTitle: string;
    }> = [];

    for (const asset of affected) {
      const subRel = asset.relPath.slice(prefix.length);
      const nextAssetRel = `${newRelPath}/${subRel}`;
      const cls = this.resolveContainerClassification(nextAssetRel);
      let nextMtimeMs: number | undefined;
      let nextFsIno: string | undefined;
      if (this.dataDb.getMode() === 'real') {
        try {
          const st = fs.statSync(resolveVaultFilePath(this.vaultPath, nextAssetRel));
          nextMtimeMs = st.mtimeMs;
          nextFsIno = normalizeFsIno(st.ino);
        } catch {
          // Keep existing stat metadata if unreadable
        }
      }
      batchEntries.push({
        assetId: asset.assetId,
        newRelPath: nextAssetRel,
        newTitle: asset.title,
        containerCode: cls.containerCode,
        containerLabel: cls.containerLabel,
        semanticRole: cls.semanticRole,
        mtimeMs: nextMtimeMs,
        fsIno: nextFsIno,
      });
      renamed.push({
        assetId: asset.assetId,
        oldRelPath: asset.relPath,
        newRelPath: nextAssetRel,
      });
      favUpdates.push({
        assetId: asset.assetId,
        oldRelPath: asset.relPath,
        newRelPath: nextAssetRel,
        oldTitle: asset.title,
        newTitle: asset.title,
      });
    }

    if (batchEntries.length > 0) {
      this.dataDb.assets.renameAssetsBatch(batchEntries);
      const indexBatch = affected.map((asset, idx) => {
        const nextEntry = batchEntries[idx];
        let body = asset.body;
        if (
          this.dataDb.getMode() === 'real' &&
          (asset.fileTypeCode === 'md' || asset.fileTypeCode === 'txt')
        ) {
          try {
            body = fs.readFileSync(resolveVaultFilePath(this.vaultPath, nextEntry.newRelPath), 'utf8');
          } catch {
            body = asset.body;
          }
        }
        this.onSelfWrite?.(asset.assetId, asset.fingerprint, sha256Text(body || ''));
        return {
          assetId: asset.assetId,
          relPath: nextEntry.newRelPath,
          title: nextEntry.newTitle,
          fileType: asset.fileTypeCode,
          category: nextEntry.containerCode,
          sizeBytes: asset.sizeBytes,
          mtimeMs: nextEntry.mtimeMs ?? asset.mtimeMs,
          body,
        };
      });
      this.indexDb.applyChanges([], indexBatch);
      this.syncFavoritesOnRename(favUpdates);
    }

    const containers = this.refreshContainersCache();
    return {
      oldRelPath,
      newRelPath,
      movedCount: renamed.length,
      renamed,
      containers,
    };
  }

  private inspectFile(relPath: string, type: FileTypeCode, allowInternalLink = false) {
    const root = this.resolveRealVaultRoot();
    const parts = relPath.split('/');
    const segments = relPath.startsWith('.ark/inbox/') ? parts.slice(2) : parts;
    if (segments.some(part => !part || part.startsWith('.') || IGNORED_DIR_NAMES.has(part))) {
      throw new StorageError('INVALID_PATH', '不允许操作系统目录或隐藏文件。');
    }
    const target = path.resolve(root, relPath);
    if (!isPathInside(root, target)) throw new StorageError('INVALID_PATH', '仅支持知识库内的文件。');
    let current = root;
    for (const part of path.relative(root, target).split(path.sep)) {
      current = path.join(current, part);
      const st = fs.lstatSync(current, { throwIfNoEntry: false });
      if (!st) throw new StorageError('FILE_NOT_FOUND', '原文件不存在，请先从系统废纸篓还原到原位置。');
      if (st.isSymbolicLink()) {
        if (!allowInternalLink) throw new StorageError('UNSAFE_PATH', '符号链接不能执行本地删除或替换。');
        resolveVaultFilePath(root, relPath);
        break;
      }
    }
    const stat = fs.statSync(target);
    if (!stat.isFile()) throw new StorageError('NOT_FILE', '仅支持普通文件。');
    const fsIno = normalizeFsIno(stat.ino);
    const text = isTextReadableType(type) ? fs.readFileSync(target, 'utf8') : undefined;
    const fingerprint = text === undefined ? computeFileFingerprint(target, stat.size) : sha256Text(text);
    const token = sha256Text(JSON.stringify([relPath, fsIno, stat.size, stat.ctimeMs, stat.mtimeMs, fingerprint]));
    return { target, text, fsIno, fingerprint, token, sizeBytes: stat.size, mtimeMs: stat.mtimeMs };
  }

  previewRemoval(assetId: string): RemovalPreview {
    if (this.dataDb.getMode() === 'demo') return { reason: '演示空间仅支持从 OneArk 移除。' };
    if (this.isReadOnly()) return { reason: '知识库为只读。' };
    const asset = this.dataDb.assets.getActiveAssetById(assetId);
    if (!asset) return { reason: '文档已移除，请刷新。' };
    try {
      const file = this.inspectFile(asset.relPath, asset.fileTypeCode);
      if (!asset.isInbox && (asset.mtimeMs !== file.mtimeMs || asset.sizeBytes !== file.sizeBytes ||
          (asset.fsIno && file.fsIno !== asset.fsIno))) return { reason: '原文件已变化，请刷新后重试。' };
      return { token: file.token };
    } catch (error) {
      return { reason: error instanceof StorageError ? error.message : '无法核对本地文件。' };
    }
  }

  async trashVaultDoc(assetId: string, trashHandler?: TrashFileHandler): Promise<TrashVaultDocResult> {
    const mode = this.dataDb.getMode() === 'demo' ? 'platform' : 'local';
    return this.removeDocument(assetId, mode, this.previewRemoval(assetId).token, trashHandler);
  }

  async removeDocument(assetId: string, mode: 'local' | 'platform', token?: string,
    trashHandler?: TrashFileHandler): Promise<TrashVaultDocResult> {
    this.ensureWritable();
    const asset = this.dataDb.assets.getActiveAssetById(assetId);
    if (!asset || (mode !== 'local' && mode !== 'platform')) {
      throw new StorageError('INVALID_REMOVAL', '资料或删除方式无效，请刷新。');
    }
    const { relPath, title, isInbox } = asset;
    if (mode === 'local' && isInbox !== relPath.startsWith('.ark/inbox/')) {
      throw new StorageError('INVALID_PATH', '随手记只允许操作库内副本。');
    }
    let revisionHash = '';
    let file: ReturnType<typeof this.inspectFile> | undefined;
    if (this.dataDb.getMode() === 'real') {
      try {
        file = this.inspectFile(relPath, asset.fileTypeCode, mode === 'platform');
      } catch (error) {
        if (mode === 'local') throw error;
      }
    }
    if (mode === 'local') {
      if (!file || !token || file.token !== token) {
        throw new StorageError('FILE_CHANGED', '原件已变化，请重新确认。');
      }
      if (isTextReadableType(asset.fileTypeCode)) {
        const revDir = path.join(this.arkDir, 'revisions');
        if (fs.lstatSync(revDir, { throwIfNoEntry: false })?.isSymbolicLink()) {
          throw new StorageError('INVALID_PATH', '修订备份目录不能是符号链接。');
        }
        const text = file.text ?? '';
        revisionHash = file.fingerprint;
        writeRevisionSnapshot(this.arkDir, text, revisionHash);
        if (text && fs.readFileSync(path.join(revDir, revisionHash + '.md'), 'utf8') !== text) {
          throw new StorageError('BACKUP_FAILED', '修订备份校验失败，原件未移动。');
        }
      }
      if (this.inspectFile(relPath, asset.fileTypeCode).token !== token) throw new StorageError('FILE_CHANGED', '原件已变化，请重新确认。');
      if (trashHandler) {
        await trashHandler(file.target);
      } else {
        const dir = path.join(this.arkDir, 'trash');
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        renameWithRetrySync(file.target, path.join(dir, crypto.randomUUID() + '_' + path.basename(file.target)));
      }
      if (fs.existsSync(file.target)) throw new StorageError('TRASH_FAILED', '原路径仍有文件，请核对后重试。');
    }
    this.dataDb.assets.markAssetMissing(assetId, {
      assetId, title, isInbox, relPath, removedAt: new Date().toISOString(), local: mode === 'local',
    }, file);
    try {
      this.indexDb.deleteDocument(assetId);
    } catch {
      this.dataDb.setSetting('index_dirty', true);
    }
    return { assetId, relPath, revisionHash, containers: this.refreshContainersCache() };
  }

  restoreDocument(assetId: string, selectedPath?: string): void {
    this.ensureWritable();
    const entry = this.dataDb.assets.documentTrash().find(r => r.assetId === assetId);
    const asset = this.dataDb.assets.getAssetById(assetId);
    if (!entry || !asset?.isMissing) throw new StorageError('NOT_REMOVED', '记录已变化，请刷新。');
    let relPath = entry.relPath;
    let restored;
    if (this.dataDb.getMode() === 'real') {
      if (selectedPath) {
        // macOS 文件选择器可能返回 /var 而库根为 /private/var，先核实目录别名，再校验文件本身。
        const selected = path.join(fs.realpathSync(path.dirname(selectedPath)), path.basename(selectedPath));
        relPath = path.relative(this.resolveRealVaultRoot(), selected).split(path.sep).join('/');
        const allowed = asset.isInbox ? relPath.startsWith('.ark/inbox/') :
          !relPath.split('/').some(part => part.startsWith('.') || IGNORED_DIR_NAMES.has(part));
        if (!allowed || path.extname(relPath) !== path.extname(entry.relPath)) {
          throw new StorageError('INVALID_PATH', '请在原知识库中选择相同类型的原文件。');
        }
      }
      const file = this.inspectFile(relPath, asset.fileTypeCode, !entry.local && !selectedPath);
      const sameFile = !entry.local && !selectedPath && file.fsIno && file.fsIno === asset.fsIno;
      if (!sameFile && file.fingerprint !== asset.fingerprint) {
        throw new StorageError('FILE_CONFLICT', '无法确认是原文件，请重新选择原件或取消。');
      }
      const body = asset.isInbox ? asset.body : file.text ?? '';
      restored = { ...file, body };
    }
    const doc = this.dataDb.assets.restoreDocument(assetId, relPath, restored);
    if (relPath !== entry.relPath) this.refreshContainersCache();
    try {
      this.indexDb.upsertDocument({ ...doc, fileType: doc.fileTypeCode, category: doc.containerCode });
    } catch {
      this.dataDb.setSetting('index_dirty', true);
    }
  }

  savePastedImage(input: SavePastedImageInput): SavePastedImageResult {
    this.ensureWritable();
    if (this.dataDb.getMode() !== 'real') {
      throw new StorageError('NOT_REAL_WORKSPACE', '演示空间不支持粘贴外部图片写入磁盘，请挂载正式知识库后使用。');
    }
    const docAssetId = String(input.docAssetId ?? '').trim();
    const doc = this.dataDb.assets.getActiveAssetById(docAssetId);
    if (!doc) {
      throw new StorageError('FILE_NOT_FOUND', '当前编辑的文档不存在。');
    }

    const rawDataUrl = String(input.dataUrl ?? '').trim();
    const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(rawDataUrl);
    if (!match) {
      throw new StorageError('UNSUPPORTED_IMAGE_TYPE', '剪贴板图片格式无效（需为 base64 位图数据）。');
    }
    const declaredMime = input.mimeType || match[1];
    const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    if (buf.byteLength > MAX_PASTED_IMAGE_BYTES) {
      throw new StorageError('IMAGE_TOO_LARGE', '粘贴图片不能超过 20MB。');
    }
    const detected = detectImageTypeFromBuffer(buf, declaredMime);

    const docDir =
      !doc.relPath.startsWith('.ark/') && doc.relPath.includes('/')
        ? doc.relPath.slice(0, doc.relPath.lastIndexOf('/'))
        : '';
    const assetsRelDir = docDir ? `${docDir}/assets` : 'assets';
    const realVault = this.resolveRealVaultRoot();
    const assetsAbsDir = ensureSafeInVaultDir(realVault, assetsRelDir, true);

    const stamp = formatPasteTimestamp();
    const rand = crypto.randomBytes(2).toString('hex');
    const fileName = `paste-${stamp}-${rand}.${detected.ext}`;
    const targetAbs = path.join(assetsAbsDir, fileName);
    if (!isPathInside(realVault, targetAbs)) {
      throw new StorageError('PATH_OUT_OF_VAULT', '图片目标路径超出知识库边界。');
    }

    const tmpPath = path.join(assetsAbsDir, `.paste_${crypto.randomUUID().slice(0, 8)}.tmp`);
    try {
      fs.writeFileSync(tmpPath, buf, { flag: 'wx' });
      renameWithRetrySync(tmpPath, targetAbs);
    } finally {
      fs.rmSync(tmpPath, { force: true });
    }

    const stat = fs.statSync(targetAbs);
    const fingerprint = computeBufferFingerprint(buf);
    const vaultRelPath = `${assetsRelDir}/${fileName}`;
    const cls = this.resolveContainerClassification(vaultRelPath);
    const imageAssetId = `ast_${crypto.randomUUID()}`;
    const title = deriveTitle(fileName, `.${detected.ext}`);

    const imageDoc = this.dataDb.assets.insertCreatedAsset({
      assetId: imageAssetId,
      relPath: vaultRelPath,
      title,
      containerCode: cls.containerCode,
      containerLabel: cls.containerLabel,
      semanticRole: cls.semanticRole,
      fileTypeCode: 'image',
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
      fsIno: normalizeFsIno(stat.ino),
      fingerprint,
      body: '',
      firstSeenAt: new Date(stat.mtimeMs).toISOString(),
      readStatus: 'read',
    });

    this.refreshContainersCache();
    this.onSelfWrite?.(imageAssetId, fingerprint, fingerprint);
    return {
      markdownRelPath: `assets/${fileName}`,
      vaultRelPath,
      imageDoc,
    };
  }
}
