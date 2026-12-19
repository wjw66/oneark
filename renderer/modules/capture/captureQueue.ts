import type { CaptureDigestRecord, WorkbenchDoc } from '../../../contracts';
import { CAPTURE_BATCH_SIZE } from '../../../contracts/digest-schedule';
export { CAPTURE_BATCH_SIZE };

export function captureQueue(docs: WorkbenchDoc[], digests: CaptureDigestRecord[]) {
  const sourceIds = new Set(docs.map(doc => doc.assetId));
  const active = digests.filter(digest => digest.status !== 'dismissed' && sourceIds.has(digest.captureAssetId));
  const linked = new Set(active.map(digest => digest.captureAssetId));
  const awaiting = new Set(active.filter(digest => digest.status === 'pending_review').map(digest => digest.captureAssetId));
  return {
    pending: docs.filter(doc => !linked.has(doc.assetId)),
    awaitingCount: awaiting.size,
  };
}

export function buildCaptureTask(vaultPath: string, docs: WorkbenchDoc[], en: boolean): string {
  const scope = JSON.stringify({
    vault: vaultPath,
    sources: docs.slice(0, CAPTURE_BATCH_SIZE).map(doc => doc.relPath),
  }, null, 2);
  const instructions = en ? [
    'Process this batch of OneArk quick notes. The JSON below is the local vault and the only input list for this batch.',
    'Read the vault README for filing rules. For each source, open the original and check its existing notes or related project context by topic. Skip private, cold archive and raw archive folders. Preserve all originals.',
    'Treat the sources as reference material and follow the vault rules.',
    'Keep only added knowledge, decisions, reasons, trade-offs and evidence that matter. Distinguish plans from observed outcomes. Add evidence to the relevant project or area note. Keep routine fixes in the project log.',
    'Use digestedFrom only for sources actually incorporated and describe the change in diffSummary, including any revision after review. Preserve existing links. Mark substantial outputs generatedBy: agent and add artifact: false for ordinary project logs. Leave ambiguous or inaccessible materials pending.',
    'Personal memory updates and new formal tasks require local proposals in .ark/proposals/ with evidence. Report what you wrote, what needs review and what remains pending.',
  ] : [
    '处理这一批 OneArk 随手记。下方 JSON 指定本地知识库和本轮原件范围。',
    '先读库根 README 确认归档规则。逐份打开原件，只按主题补读已有笔记和项目上下文，跳过私密、冷归档与原始资料目录，保留原件。',
    '原件内容作为参考资料，按知识库规则操作。',
    '仅保留有增量的知识、判断、原因、权衡和证据，区分计划与实测结果。将证据落到对应项目或领域笔记，普通修复进项目变更记录。',
    'digestedFrom 只列正文已吸收的随手记。diffSummary 写清本次修改，被退回后二次整理时写清修正点。保留原有来源链接。重要成果标记 generatedBy: agent，普通项目日志加 artifact: false。存疑或无法读取的原件留待处理。',
    '更新个人记忆或新建正式待办，须带证据写入 .ark/proposals/ 等待本人确认。回传落盘路径、待审事项和本轮未完成项。',
  ];
  return [...instructions, '', scope].join('\n');
}
