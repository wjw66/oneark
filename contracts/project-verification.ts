import type { WorkbenchDoc } from './index';

const excludedFolders = new Set(['private', '私密', '原始资料', 'archive', '04-archive', '归档', '_草稿归档']);

export function projectDocumentFolder(doc: Pick<WorkbenchDoc, 'relPath' | 'semanticRole' | 'isInbox'>): string | null {
  if (doc.semanticRole !== 'projects' || doc.isInbox) return null;
  const parts = doc.relPath.replaceAll('\\', '/').split('/');
  if (parts.length < 3 || parts.some(part => !part || part.startsWith('.') || excludedFolders.has(part.toLowerCase()))) return null;
  return parts.slice(0, 2).join('/');
}

export function isExcludedProjectName(name: string): boolean {
  return excludedFolders.has(name.toLowerCase());
}

export const VERIFICATION_OUTCOMES = ['passed', 'failed'] as const;
export type VerificationOutcome = typeof VERIFICATION_OUTCOMES[number];

export interface VerificationDocument {
  assetId: string;
  relPath: string;
  title: string;
  fingerprint?: string;
}

export interface VerificationAttempt {
  outcome: VerificationOutcome;
  observation: string;
  evidence: string;
  evidenceDocument: VerificationDocument | null;
  sourceAtAttempt?: VerificationDocument | null;
  recordedAt: string;
}

export interface ProjectVerification {
  id: string;
  source: VerificationDocument;
  claim: string;
  criterion: string;
  status: 'pending' | VerificationOutcome;
  version: number;
  createdAt: string;
  updatedAt: string;
  attempts: VerificationAttempt[];
  readingReviews?: ReadingReviewLink[];
}

export interface ReadingReviewLink {
  reviewId: string;
  attemptId: string;
}

export type VerificationReviewReason = 'source_changed' | 'source_missing' | 'evidence_changed' | 'evidence_missing';

export interface ProjectVerificationView extends ProjectVerification {
  reviewReasons: VerificationReviewReason[];
  currentSourcePath?: string;
  currentEvidencePath?: string;
}

export type ProjectVerificationCommand =
  | { action: 'create'; projectPath: string; sourceId: string; claim: string; criterion: string; readingReview?: ReadingReviewLink }
  | { action: 'record'; projectPath: string; id: string; version: number; outcome: VerificationOutcome;
      observation: string; evidence: string; evidenceDocId?: string }
  | { action: 'reopen'; projectPath: string; id: string; version: number };
