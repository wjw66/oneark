import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { QuickCaptureInput, QuickCaptureResult, WorkbenchDoc, FileTypeCode } from '../../../contracts';
import { DataDb, StorageError } from '../../storage/data-db';
import type { IndexDb } from '../../storage/index-db';

const FILE_TYPE_BY_EXT: Record<string, FileTypeCode> = {
  '.md': 'md',
  '.markdown': 'md',
  '.mdx': 'md',
  '.txt': 'txt',
  '.log': 'txt',
  '.json': 'txt',
  '.csv': 'txt',
  '.html': 'html',
  '.htm': 'html',
  '.pdf': 'pdf',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.webp': 'image',
  '.gif': 'image',
  '.svg': 'image',
  '.bmp': 'image',
  '.ico': 'image',
  '.mp3': 'audio',
  '.wav': 'audio',
  '.m4a': 'audio',
  '.mp4': 'video',
  '.mov': 'video',
  '.webm': 'video',
  '.doc': 'office',
  '.docx': 'office',
  '.xls': 'office',
  '.xlsx': 'office',
  '.ppt': 'office',
  '.pptx': 'office',
};

function detectCaptureFileType(fileName: string): FileTypeCode {
  const ext = path.extname(fileName).toLowerCase();
  return FILE_TYPE_BY_EXT[ext] ?? 'note';
}

function sanitizeFileName(raw: string): string {
  const base = path
    .basename(raw)
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .trim();
  return base.slice(0, 96) || 'attachment';
}

function stripHtmlForIndex(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCaptureUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.toString();
  } catch {
    return '';
  }
}

function formatStamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    d.getFullYear(),
    pad(d.getMonth() + 1),
    pad(d.getDate()),
    '_',
    pad(d.getHours()),
    pad(d.getMinutes()),
    pad(d.getSeconds()),
  ].join('');
}

export class CaptureService {
  constructor(
    private readonly vaultPath: string,
    private readonly arkDir: string,
    private readonly dataDb: DataDb,
    private readonly indexDb: IndexDb,
  ) {}
  createQuickCapture(input: QuickCaptureInput): QuickCaptureResult {
    const { dataDb, indexDb } = this;
    let indexPending = false;
    const lookup = (id: string) => {
      const existing = dataDb.findDocByCaptureRequestId(id);
      if (existing && !fs.existsSync(path.join(this.vaultPath, existing.relPath))) {
        throw new StorageError('CAPTURE_FILE_MISSING', '记录存在但原件缺失，请从备份恢复，草稿已保留');
      }
      if (
        existing &&
        (existing.captureKind !== input.kind ||
          (input.kind === 'text' && existing.body !== input.text?.trim()) ||
          (input.kind === 'link' && existing.captureUrl !== normalizeCaptureUrl(input.url ?? '')))
      ) {
        throw new StorageError('REQUEST_CONFLICT', '请求标识与已有记录内容不符');
      }
      return existing;
    };
    // Only a failed business commit may remove the new file. Indexing is recoverable.
    const commit = (file: string, record: Parameters<DataDb['createQuickCaptureRecord']>[0]) => {
      let result;
      try {
        result = dataDb.createQuickCaptureRecord(record);
      } catch (err) {
        this.safeUnlink(file);
        throw err;
      }
      if (result.deduplicated) this.safeUnlink(file);
      const doc = result.doc;
      try {
        indexDb.upsertDocument({ ...doc, fileType: doc.fileTypeCode, category: doc.containerCode });
      } catch {
        indexPending = true;
        try {
          dataDb.setSetting('index_dirty', true);
        } catch {
          /* startup always reconciles */
        }
      }
      return result;
    };
    const baseReqId = String(input.requestId ?? '').trim() || `req_${crypto.randomUUID()}`;
    const kind = input.kind;

    if (kind === 'text') {
      const trimmed = String(input.text ?? '').trim();
      if (!trimmed) {
        throw new StorageError('EMPTY_CONTENT', '请输入内容，不能只填空格。');
      }
      const existing = lookup(baseReqId);
      if (existing) {
        return { docs: [existing], deduplicated: true };
      }

      const inboxDir = path.join(this.arkDir, 'inbox');
      const now = new Date();
      const shortId = crypto.randomUUID();
      const fileName = `quick_${formatStamp(now)}_${shortId}.md`;
      const absPath = path.join(inboxDir, fileName);
      const relPath = `.ark/inbox/${fileName}`;
      const title =
        String(input.title ?? '').trim() ||
        trimmed
          .split(/\r?\n/)[0]
          .replace(/^#+\s*/, '')
          .trim()
          .slice(0, 48) ||
        '快速记录';
      const fileContent = [
        '---',
        'captureType: text',
        'dreamStatus: pending_triage',
        `requestId: ${baseReqId}`,
        `createdAt: ${now.toISOString()}`,
        '---',
        '',
        trimmed,
        '',
      ].join('\n');

      this.writeFileAtomically(inboxDir, absPath, fileContent);

      const res = commit(absPath, {
        requestId: baseReqId,
        kind: 'text',
        title,
        relPath,
        fileTypeCode: 'note',
        sizeBytes: Buffer.byteLength(fileContent, 'utf-8'),
        mtimeMs: now.getTime(),
        body: trimmed,
      });
      return { docs: [res.doc], deduplicated: res.deduplicated, indexPending };
    }

    if (kind === 'link') {
      const normalizedUrl = normalizeCaptureUrl(String(input.url ?? ''));
      if (!normalizedUrl) {
        throw new StorageError('INVALID_URL', '请输入有效的链接地址（http:// 或 https://）。');
      }
      const existing = lookup(baseReqId);
      if (existing) {
        return { docs: [existing], deduplicated: true };
      }

      const noteText = String(input.text ?? '').trim();
      const parsedUrl = new URL(normalizedUrl);
      const fallbackTitle =
        `${parsedUrl.hostname}${parsedUrl.pathname !== '/' ? parsedUrl.pathname : ''}`.slice(0, 64);
      const title = String(input.title ?? '').trim() || fallbackTitle || normalizedUrl.slice(0, 64);

      const inboxDir = path.join(this.arkDir, 'inbox');
      const now = new Date();
      const shortId = crypto.randomUUID();
      const fileName = `link_${formatStamp(now)}_${shortId}.md`;
      const absPath = path.join(inboxDir, fileName);
      const relPath = `.ark/inbox/${fileName}`;
      const bodyLines = [`# ${title}`, '', `- 链接：${normalizedUrl}`];
      if (noteText) {
        bodyLines.push('', noteText);
      }
      const body = bodyLines.join('\n');
      const fileContent = [
        '---',
        'captureType: link',
        'dreamStatus: pending_triage',
        `url: ${normalizedUrl}`,
        `requestId: ${baseReqId}`,
        `createdAt: ${now.toISOString()}`,
        '---',
        '',
        body,
        '',
      ].join('\n');

      this.writeFileAtomically(inboxDir, absPath, fileContent);

      const res = commit(absPath, {
        requestId: baseReqId,
        kind: 'link',
        title,
        relPath,
        fileTypeCode: 'note',
        sizeBytes: Buffer.byteLength(fileContent, 'utf-8'),
        mtimeMs: now.getTime(),
        body: `${title}\n${normalizedUrl}${noteText ? `\n${noteText}` : ''}`,
        captureUrl: normalizedUrl,
      });
      return { docs: [res.doc], deduplicated: res.deduplicated, indexPending };
    }

    if (kind === 'file') {
      const srcPaths = Array.isArray(input.sourceFilePaths)
        ? input.sourceFilePaths.map((p) => String(p ?? '').trim()).filter(Boolean)
        : [];
      if (!srcPaths.length) {
        throw new StorageError('EMPTY_CONTENT', '请先选择或拖入至少一个文件。');
      }

      const filesDir = path.join(this.arkDir, 'inbox', 'files');
      const savedDocs: WorkbenchDoc[] = [];
      let allDeduped = true;

      for (let i = 0; i < srcPaths.length; i++) {
        const srcPath = srcPaths[i];
        const perFileReqId =
          srcPaths.length === 1
            ? baseReqId
            : baseReqId + '#' + crypto.createHash('sha256').update(srcPath).digest('hex');
        const existing = lookup(perFileReqId);
        if (existing) {
          savedDocs.push(existing);
          continue;
        }
        allDeduped = false;

        let srcStat: fs.Stats;
        try {
          srcStat = fs.statSync(srcPath);
          if (!srcStat.isFile()) {
            throw new Error('NOT_A_FILE');
          }
          fs.accessSync(srcPath, fs.constants.R_OK);
        } catch {
          throw new StorageError('SOURCE_FILE_UNREADABLE', `无法读取源文件：${path.basename(srcPath)}`);
        }

        const now = new Date();
        const safeName = sanitizeFileName(srcPath);
        const shortId = crypto.randomUUID();
        const destName = `${formatStamp(now)}_${shortId}_${safeName}`;
        const destAbs = path.join(filesDir, destName);
        const relPath = `.ark/inbox/files/${destName}`;
        const fileTypeCode = detectCaptureFileType(safeName);

        try {
          fs.mkdirSync(filesDir, { recursive: true });
          const tmpDest = path.join(filesDir, `.tmp_${shortId}_${safeName}`);
          fs.copyFileSync(srcPath, tmpDest);
          fs.renameSync(tmpDest, destAbs);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new StorageError('CAPTURE_WRITE_FAILED', `保存文件失败（请检查目录写入权限）：${msg}`);
        }

        let extractedBody = safeName;
        const noteText = String(input.text ?? '').trim();
        if (fileTypeCode === 'md' || fileTypeCode === 'txt' || fileTypeCode === 'html') {
          try {
            const raw = fs.readFileSync(destAbs, 'utf-8');
            extractedBody = fileTypeCode === 'html' ? stripHtmlForIndex(raw) : raw;
          } catch {
            extractedBody = safeName;
          }
        } else if (noteText) {
          extractedBody = `${safeName}\n${noteText}`;
        }

        const stem = safeName.replace(/\.[^.]+$/, '') || safeName;
        const title = srcPaths.length === 1 && input.title?.trim() ? input.title.trim() : stem;

        const res = commit(destAbs, {
          requestId: perFileReqId,
          kind: 'file',
          title,
          relPath,
          fileTypeCode,
          sizeBytes: srcStat.size,
          mtimeMs: now.getTime(),
          body: extractedBody,
        });
        savedDocs.push(res.doc);
      }

      return { docs: savedDocs, deduplicated: allDeduped, indexPending };
    }

    if (kind === 'image') {
      const rawDataUrl = String(input.imageDataUrl ?? '').trim();
      if (!rawDataUrl) {
        throw new StorageError('EMPTY_CONTENT', '未检测到剪贴板图片内容。');
      }
      const existing = lookup(baseReqId);
      if (existing) {
        return { docs: [existing], deduplicated: true };
      }

      const dataUrlMatch = rawDataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
      const mimeRaw = (dataUrlMatch?.[1] ?? input.imageMimeType ?? '').toLowerCase();
      const base64Body = dataUrlMatch ? dataUrlMatch[2] : rawDataUrl;
      const extByMime: Record<string, string> = {
        'image/png': '.png',
        'image/jpeg': '.jpg',
        'image/jpg': '.jpg',
        'image/webp': '.webp',
        'image/gif': '.gif',
      };
      const ext = extByMime[mimeRaw];
      if (!ext) {
        throw new StorageError(
          'UNSUPPORTED_IMAGE_MIME',
          `不支持的粘贴图片格式：${mimeRaw || '未知'}（仅支持 PNG / JPEG / WebP / GIF）`,
        );
      }

      const bytes = Buffer.from(base64Body.replace(/\s+/g, ''), 'base64');
      if (!bytes.length) {
        throw new StorageError('EMPTY_CONTENT', '粘贴图片内容为空。');
      }
      if (bytes.length > 20 * 1024 * 1024) {
        throw new StorageError('IMAGE_TOO_LARGE', '粘贴图片体积超过 20MB 上限，请改用本地文件附件方式保存。');
      }

      const filesDir = path.join(this.arkDir, 'inbox', 'files');
      const now = new Date();
      const shortId = crypto.randomUUID();
      const destName = `paste_${formatStamp(now)}_${shortId}${ext}`;
      const destAbs = path.join(filesDir, destName);
      const relPath = `.ark/inbox/files/${destName}`;

      try {
        fs.mkdirSync(filesDir, { recursive: true });
        const tmpDest = path.join(filesDir, `.tmp_${shortId}${ext}`);
        fs.writeFileSync(tmpDest, bytes, { flag: 'wx', mode: 0o600 });
        fs.renameSync(tmpDest, destAbs);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new StorageError('CAPTURE_WRITE_FAILED', `保存粘贴截图失败（请检查目录写入权限）：${msg}`);
      }

      const caption = String(input.text ?? '').trim();
      const title =
        String(input.title ?? '').trim() ||
        (caption ? caption.split(/\r?\n/)[0].slice(0, 48) : `截图 ${formatStamp(now).slice(0, 15)}`);
      const res = commit(destAbs, {
        requestId: baseReqId,
        kind: 'image',
        title,
        relPath,
        fileTypeCode: 'image',
        sizeBytes: bytes.length,
        mtimeMs: now.getTime(),
        body: caption || title,
      });
      return { docs: [res.doc], deduplicated: res.deduplicated, indexPending };
    }

    throw new StorageError('INVALID_CAPTURE_KIND', '不支持的快记类型。');
  }

  async createQuickCaptureAsync(
    input: QuickCaptureInput,
    options: { deferIndex?: boolean } = {},
  ): Promise<QuickCaptureResult> {
    const { dataDb, indexDb } = this;
    const deferIndex = Boolean(options.deferIndex);
    let indexPending = false;
    const deferredDocs: WorkbenchDoc[] = [];

    const lookup = async (id: string) => {
      const existing = dataDb.findDocByCaptureRequestId(id);
      if (existing) {
        const existsOnDisk = await fs.promises
          .access(path.join(this.vaultPath, existing.relPath), fs.constants.F_OK)
          .then(() => true)
          .catch(() => false);
        if (!existsOnDisk) {
          throw new StorageError('CAPTURE_FILE_MISSING', '记录存在但原件缺失，请从备份恢复，草稿已保留');
        }
      }
      if (
        existing &&
        (existing.captureKind !== input.kind ||
          (input.kind === 'text' && existing.body !== input.text?.trim()) ||
          (input.kind === 'link' && existing.captureUrl !== normalizeCaptureUrl(input.url ?? '')))
      ) {
        throw new StorageError('REQUEST_CONFLICT', '请求标识与已有记录内容不符');
      }
      return existing;
    };

    const flushDeferredIndex = (docs: WorkbenchDoc[]) => {
      if (!docs.length) return;
      try {
        dataDb.setSetting('index_dirty', true);
      } catch {
        /* non-fatal */
      }
      setImmediate(() => {
        if (dataDb.isClosed() || indexDb.isClosed()) return;
        try {
          for (const doc of docs) {
            if (!dataDb.getDocPreviewMeta(doc.assetId)) continue;
            indexDb.upsertDocument({
              ...doc,
              fileType: doc.fileTypeCode,
              category: doc.containerCode,
            });
          }
          try {
            dataDb.setSetting('index_dirty', false);
          } catch {
            /* workspace may have closed; startup reconciles */
          }
        } catch {
          try {
            dataDb.setSetting('index_dirty', true);
          } catch {
            /* startup always reconciles */
          }
        }
      });
    };

    const commit = (file: string, record: Parameters<DataDb['createQuickCaptureRecord']>[0]) => {
      let result;
      try {
        result = dataDb.createQuickCaptureRecord(record);
      } catch (err) {
        this.safeUnlink(file);
        throw err;
      }
      if (result.deduplicated) this.safeUnlink(file);
      const doc = result.doc;
      if (deferIndex) {
        deferredDocs.push(doc);
      } else {
        try {
          indexDb.upsertDocument({ ...doc, fileType: doc.fileTypeCode, category: doc.containerCode });
        } catch {
          indexPending = true;
          try {
            dataDb.setSetting('index_dirty', true);
          } catch {
            /* startup always reconciles */
          }
        }
      }
      return result;
    };

    const baseReqId = String(input.requestId ?? '').trim() || `req_${crypto.randomUUID()}`;
    const kind = input.kind;

    if (kind === 'text') {
      const trimmed = String(input.text ?? '').trim();
      if (!trimmed) {
        throw new StorageError('EMPTY_CONTENT', '请输入内容，不能只填空格。');
      }
      const existing = await lookup(baseReqId);
      if (existing) {
        return { docs: [existing], deduplicated: true };
      }

      const inboxDir = path.join(this.arkDir, 'inbox');
      const now = new Date();
      const shortId = crypto.randomUUID();
      const fileName = `quick_${formatStamp(now)}_${shortId}.md`;
      const absPath = path.join(inboxDir, fileName);
      const relPath = `.ark/inbox/${fileName}`;
      const title =
        String(input.title ?? '').trim() ||
        trimmed
          .split(/\r?\n/)[0]
          .replace(/^#+\s*/, '')
          .trim()
          .slice(0, 48) ||
        '快速记录';
      const fileContent = [
        '---',
        'captureType: text',
        'dreamStatus: pending_triage',
        `requestId: ${baseReqId}`,
        `createdAt: ${now.toISOString()}`,
        '---',
        '',
        trimmed,
        '',
      ].join('\n');

      await this.writeFileAtomicallyAsync(inboxDir, absPath, fileContent);

      const res = commit(absPath, {
        requestId: baseReqId,
        kind: 'text',
        title,
        relPath,
        fileTypeCode: 'note',
        sizeBytes: Buffer.byteLength(fileContent, 'utf-8'),
        mtimeMs: now.getTime(),
        body: trimmed,
      });
      if (deferIndex) flushDeferredIndex(deferredDocs);
      return { docs: [res.doc], deduplicated: res.deduplicated, indexPending };
    }

    if (kind === 'link') {
      const normalizedUrl = normalizeCaptureUrl(String(input.url ?? ''));
      if (!normalizedUrl) {
        throw new StorageError('INVALID_URL', '请输入有效的链接地址（http:// 或 https://）。');
      }
      const existing = await lookup(baseReqId);
      if (existing) {
        return { docs: [existing], deduplicated: true };
      }

      const noteText = String(input.text ?? '').trim();
      const parsedUrl = new URL(normalizedUrl);
      const fallbackTitle =
        `${parsedUrl.hostname}${parsedUrl.pathname !== '/' ? parsedUrl.pathname : ''}`.slice(0, 64);
      const title = String(input.title ?? '').trim() || fallbackTitle || normalizedUrl.slice(0, 64);

      const inboxDir = path.join(this.arkDir, 'inbox');
      const now = new Date();
      const shortId = crypto.randomUUID();
      const fileName = `link_${formatStamp(now)}_${shortId}.md`;
      const absPath = path.join(inboxDir, fileName);
      const relPath = `.ark/inbox/${fileName}`;
      const bodyLines = [`# ${title}`, '', `- 链接：${normalizedUrl}`];
      if (noteText) {
        bodyLines.push('', noteText);
      }
      const body = bodyLines.join('\n');
      const fileContent = [
        '---',
        'captureType: link',
        'dreamStatus: pending_triage',
        `url: ${normalizedUrl}`,
        `requestId: ${baseReqId}`,
        `createdAt: ${now.toISOString()}`,
        '---',
        '',
        body,
        '',
      ].join('\n');

      await this.writeFileAtomicallyAsync(inboxDir, absPath, fileContent);

      const res = commit(absPath, {
        requestId: baseReqId,
        kind: 'link',
        title,
        relPath,
        fileTypeCode: 'note',
        sizeBytes: Buffer.byteLength(fileContent, 'utf-8'),
        mtimeMs: now.getTime(),
        body: `${title}\n${normalizedUrl}${noteText ? `\n${noteText}` : ''}`,
        captureUrl: normalizedUrl,
      });
      if (deferIndex) flushDeferredIndex(deferredDocs);
      return { docs: [res.doc], deduplicated: res.deduplicated, indexPending };
    }

    if (kind === 'file') {
      const srcPaths = Array.isArray(input.sourceFilePaths)
        ? input.sourceFilePaths.map((p) => String(p ?? '').trim()).filter(Boolean)
        : [];
      if (!srcPaths.length) {
        throw new StorageError('EMPTY_CONTENT', '请先选择或拖入至少一个文件。');
      }

      const filesDir = path.join(this.arkDir, 'inbox', 'files');
      const savedDocs: WorkbenchDoc[] = [];
      let allDeduped = true;

      for (let i = 0; i < srcPaths.length; i++) {
        const srcPath = srcPaths[i];
        const perFileReqId =
          srcPaths.length === 1
            ? baseReqId
            : baseReqId + '#' + crypto.createHash('sha256').update(srcPath).digest('hex');
        const existing = await lookup(perFileReqId);
        if (existing) {
          savedDocs.push(existing);
          continue;
        }
        allDeduped = false;

        let srcStat: fs.Stats;
        try {
          srcStat = await fs.promises.stat(srcPath);
          if (!srcStat.isFile()) {
            throw new Error('NOT_A_FILE');
          }
          await fs.promises.access(srcPath, fs.constants.R_OK);
        } catch {
          throw new StorageError('SOURCE_FILE_UNREADABLE', `无法读取源文件：${path.basename(srcPath)}`);
        }

        const now = new Date();
        const safeName = sanitizeFileName(srcPath);
        const shortId = crypto.randomUUID();
        const destName = `${formatStamp(now)}_${shortId}_${safeName}`;
        const destAbs = path.join(filesDir, destName);
        const relPath = `.ark/inbox/files/${destName}`;
        const fileTypeCode = detectCaptureFileType(safeName);

        try {
          await fs.promises.mkdir(filesDir, { recursive: true });
          const tmpDest = path.join(filesDir, `.tmp_${shortId}_${safeName}`);
          await fs.promises.copyFile(srcPath, tmpDest);
          await fs.promises.rename(tmpDest, destAbs);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new StorageError('CAPTURE_WRITE_FAILED', `保存文件失败（请检查目录写入权限）：${msg}`);
        }

        let extractedBody = safeName;
        const noteText = String(input.text ?? '').trim();
        if (fileTypeCode === 'md' || fileTypeCode === 'txt' || fileTypeCode === 'html') {
          try {
            const raw = await fs.promises.readFile(destAbs, 'utf-8');
            extractedBody = fileTypeCode === 'html' ? stripHtmlForIndex(raw) : raw;
          } catch {
            extractedBody = safeName;
          }
        } else if (noteText) {
          extractedBody = `${safeName}\n${noteText}`;
        }

        const stem = safeName.replace(/\.[^.]+$/, '') || safeName;
        const title = srcPaths.length === 1 && input.title?.trim() ? input.title.trim() : stem;

        const res = commit(destAbs, {
          requestId: perFileReqId,
          kind: 'file',
          title,
          relPath,
          fileTypeCode,
          sizeBytes: srcStat.size,
          mtimeMs: now.getTime(),
          body: extractedBody,
        });
        savedDocs.push(res.doc);
      }

      if (deferIndex) flushDeferredIndex(deferredDocs);
      return { docs: savedDocs, deduplicated: allDeduped, indexPending };
    }

    if (kind === 'image') {
      const rawDataUrl = String(input.imageDataUrl ?? '').trim();
      if (!rawDataUrl) {
        throw new StorageError('EMPTY_CONTENT', '未检测到剪贴板图片内容。');
      }
      const existing = await lookup(baseReqId);
      if (existing) {
        return { docs: [existing], deduplicated: true };
      }

      const dataUrlMatch = rawDataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
      const mimeRaw = (dataUrlMatch?.[1] ?? input.imageMimeType ?? '').toLowerCase();
      const base64Body = dataUrlMatch ? dataUrlMatch[2] : rawDataUrl;
      const extByMime: Record<string, string> = {
        'image/png': '.png',
        'image/jpeg': '.jpg',
        'image/jpg': '.jpg',
        'image/webp': '.webp',
        'image/gif': '.gif',
      };
      const ext = extByMime[mimeRaw];
      if (!ext) {
        throw new StorageError(
          'UNSUPPORTED_IMAGE_MIME',
          `不支持的粘贴图片格式：${mimeRaw || '未知'}（仅支持 PNG / JPEG / WebP / GIF）`,
        );
      }

      const bytes = Buffer.from(base64Body.replace(/\s+/g, ''), 'base64');
      if (!bytes.length) {
        throw new StorageError('EMPTY_CONTENT', '粘贴图片内容为空。');
      }
      if (bytes.length > 20 * 1024 * 1024) {
        throw new StorageError('IMAGE_TOO_LARGE', '粘贴图片体积超过 20MB 上限，请改用本地文件附件方式保存。');
      }

      const filesDir = path.join(this.arkDir, 'inbox', 'files');
      const now = new Date();
      const shortId = crypto.randomUUID();
      const destName = `paste_${formatStamp(now)}_${shortId}${ext}`;
      const destAbs = path.join(filesDir, destName);
      const relPath = `.ark/inbox/files/${destName}`;
      const tmpDest = path.join(filesDir, `.tmp_${shortId}${ext}`);

      try {
        await fs.promises.mkdir(filesDir, { recursive: true });
        await fs.promises.writeFile(tmpDest, bytes, { flag: 'wx', mode: 0o600 });
        await fs.promises.rename(tmpDest, destAbs);
      } catch (err) {
        this.safeUnlink(tmpDest);
        const msg = err instanceof Error ? err.message : String(err);
        throw new StorageError('CAPTURE_WRITE_FAILED', `保存粘贴截图失败（请检查目录写入权限）：${msg}`);
      }

      const caption = String(input.text ?? '').trim();
      const title =
        String(input.title ?? '').trim() ||
        (caption ? caption.split(/\r?\n/)[0].slice(0, 48) : `截图 ${formatStamp(now).slice(0, 15)}`);
      const res = commit(destAbs, {
        requestId: baseReqId,
        kind: 'image',
        title,
        relPath,
        fileTypeCode: 'image',
        sizeBytes: bytes.length,
        mtimeMs: now.getTime(),
        body: caption || title,
      });
      if (deferIndex) flushDeferredIndex(deferredDocs);
      return { docs: [res.doc], deduplicated: res.deduplicated, indexPending };
    }

    throw new StorageError('INVALID_CAPTURE_KIND', '不支持的快记类型。');
  }

  private async writeFileAtomicallyAsync(dir: string, absPath: string, content: string): Promise<void> {
    const tmpPath = path.join(dir, `.tmp_${crypto.randomUUID().slice(0, 8)}`);
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(tmpPath, content, 'utf-8');
      await fs.promises.rename(tmpPath, absPath);
    } catch (err) {
      this.safeUnlink(tmpPath);
      const msg = err instanceof Error ? err.message : String(err);
      throw new StorageError('CAPTURE_WRITE_FAILED', `保存随手记失败（请检查目录权限后重试）：${msg}`);
    }
  }

  private writeFileAtomically(dir: string, absPath: string, content: string): void {
    const tmpPath = path.join(dir, `.tmp_${crypto.randomUUID().slice(0, 8)}`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(tmpPath, content, 'utf-8');
      fs.renameSync(tmpPath, absPath);
    } catch (err) {
      this.safeUnlink(tmpPath);
      const msg = err instanceof Error ? err.message : String(err);
      throw new StorageError('CAPTURE_WRITE_FAILED', `保存随手记失败（请检查目录权限后重试）：${msg}`);
    }
  }

  private safeUnlink(absPath: string): void {
    try {
      if (fs.existsSync(absPath)) fs.unlinkSync(absPath);
    } catch {
      // Ignore cleanup failure.
    }
  }
}
