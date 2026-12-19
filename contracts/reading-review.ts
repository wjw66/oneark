export type ReadingReviewTarget = { kind: 'document'; assetId: string } |
  { kind: 'url'; url: string; title: string };

export type ReadingReviewSource = { kind: 'document'; assetId: string; title: string; relPath: string } |
  { kind: 'url'; url: string; title: string };

export interface ReadingReviewFeedback {
  evidence: string;
  additions: string;
  corrections: string;
  omissions: string;
  suggestion: string;
}

export interface ReadingReviewAttempt {
  id: string;
  answer: string;
  claim: string;
  source: ReadingReviewSource;
  sourceVersion?: string;
  snapshotVersion?: string;
  answeredAt: string;
  feedback?: ReadingReviewFeedback;
  reviewedAt?: string;
  nextDate?: string;
}

export interface ReadingReview {
  id: string;
  source: ReadingReviewSource;
  version: number;
  status: 'pending' | 'feedback' | 'reviewed' | 'skipped';
  attempts: ReadingReviewAttempt[];
  deferredUntil?: string;
}

export interface ReadingReviewView extends ReadingReview {
  sourceAvailable: boolean;
  sourceChanged: boolean;
}

export type ReadingReviewCommand =
  | { action: 'enqueue'; target: ReadingReviewTarget }
  | { action: 'answer'; id: string; version: number; answer: string; claim: string }
  | { action: 'feedback'; id: string; version: number; feedback: ReadingReviewFeedback; nextDate: string }
  | { action: 'skip' | 'resume' | 'defer'; id: string; version: number };

export function readingReviewDueDate(row: ReadingReview): string | undefined {
  return row.deferredUntil ?? row.attempts.at(-1)?.nextDate;
}
