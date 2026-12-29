import fs from 'node:fs';
import crypto from 'node:crypto';
import { resolveVaultFilePath } from '../../vault/path';
import { DataDb, StorageError } from '../../storage/data-db';
import type { IndexDb } from '../../storage/index-db';
import type { PersonalMemorySnapshot, UpdateMemoryBlockInput, WorkbenchDoc } from '../../../contracts';
import {
  parsePersonalMemory,
  replaceMarkdownBlockLines,
  updateMemoryBlockOnDisk,
  type MemorySourceDoc,
} from '../../storage/memory-parser';

export class MemoryService {
  constructor(
    private readonly vaultPath: string,
    private readonly dataDb: DataDb,
    private readonly indexDb: IndexDb,
  ) {}
  private refreshIndex(doc: WorkbenchDoc) {
    try {
      this.indexDb.upsertDocument({ ...doc, fileType: doc.fileTypeCode, category: doc.containerCode });
    } catch {
      this.dataDb.setSetting('index_dirty', true);
    }
  }

  getPersonalMemory(): PersonalMemorySnapshot {
    const dataDb = this.dataDb;
    const mode = dataDb.getMode();
    const containers = dataDb.getContainersCache();
    const hasPersonalDir = containers.some((c) => c.semanticRole === 'personal');
    const personalDocs = dataDb
      .listDocs(mode !== 'real', undefined, true)
      .filter((d) => !d.isInbox && d.semanticRole === 'personal');

    const sources: MemorySourceDoc[] = personalDocs.map((doc) => {
      if (mode === 'real' && this.vaultPath && (doc.fileTypeCode === 'md' || doc.fileTypeCode === 'note')) {
        try {
          const absPath = resolveVaultFilePath(this.vaultPath, doc.relPath);
          const stat = fs.statSync(absPath);
          const content = fs.readFileSync(absPath, 'utf-8');
          return { doc, content, mtimeMs: stat.mtimeMs };
        } catch {
          // Fall back to cached body if disk file is temporarily unreadable.
        }
      }
      return { doc, content: doc.body || '', mtimeMs: doc.mtimeMs };
    });

    return parsePersonalMemory({ mode, hasPersonalDir, sources });
  }

  updateMemoryBlock(input: UpdateMemoryBlockInput): PersonalMemorySnapshot {
    const dataDb = this.dataDb;
    const mode = dataDb.getMode();
    const targetDoc = dataDb.listDocs(true, [input.docId])[0];
    if (
      !targetDoc ||
      targetDoc.relPath !== input.relPath ||
      targetDoc.semanticRole !== 'personal' ||
      !['md', 'note'].includes(targetDoc.fileTypeCode)
    ) {
      throw new StorageError('FILE_NOT_FOUND', '未找到对应的个人记忆文档。');
    }

    if (mode === 'real') {
      const baseline = this.getPersonalMemory();
      const blocks = [
        baseline.profileBlocks,
        baseline.semanticBlocks,
        baseline.cognitionDomains,
        baseline.episodicTaskBlocks,
        baseline.decisions,
        baseline.feedbackBlocks,
      ].flat();
      const current = blocks.find(
        (b) => b.docId === input.docId && b.startLine === input.startLine && b.endLine === input.endLine,
      );
      if (!current || (input.expectedHash && input.expectedHash !== current.sourceHash)) {
        throw new StorageError('CONFLICT_MODIFIED', '记忆块已被外部修改，请刷新后比对。');
      }
      const { updatedContent, newMtimeMs } = updateMemoryBlockOnDisk({
        vaultRoot: this.vaultPath,
        relPath: targetDoc.relPath,
        expectedMtimeMs: input.expectedMtimeMs,
        expectedHash: input.expectedHash ?? crypto.createHash('sha256').update(targetDoc.body).digest('hex'),
        startLine: input.startLine,
        endLine: input.endLine,
        headingLevel: input.headingLevel,
        newTitle: input.newTitle,
        newBody: input.newBody,
      });
      let updated: WorkbenchDoc | null;
      try {
        updated = dataDb.updateDocBodyAndStats({
          assetId: targetDoc.assetId,
          body: updatedContent,
          sizeBytes: Buffer.byteLength(updatedContent, 'utf-8'),
          mtimeMs: newMtimeMs,
        });
      } catch {
        // Disk already contains the user's edit. Never overwrite a later edit by restoring blindly.
        throw new StorageError(
          'MEMORY_REFRESH_REQUIRED',
          '文档已写入，状态同步失败。请刷新目录核对原文，勿重复提交。',
        );
      }
      if (updated) this.refreshIndex(updated);
      return this.getPersonalMemory();
    }

    const updatedContent = replaceMarkdownBlockLines({
      sourceContent: targetDoc.body || '',
      startLine: input.startLine,
      endLine: input.endLine,
      headingLevel: input.headingLevel,
      newTitle: input.newTitle,
      newBody: input.newBody,
    });
    const updated = dataDb.updateDocBodyAndStats({
      assetId: targetDoc.assetId,
      body: updatedContent,
      sizeBytes: Buffer.byteLength(updatedContent, 'utf-8'),
      mtimeMs: Date.now(),
    });
    if (updated) this.refreshIndex(updated);
    return this.getPersonalMemory();
  }
}
