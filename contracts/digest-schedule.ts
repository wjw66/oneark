export const CAPTURE_BATCH_SIZE = 12;

export interface DigestScheduleStatus {
  enabled: boolean;
  activeUntil?: string;
  lastCompletedDay?: string;
}

export interface DigestBatchSource {
  assetId: string;
  path: string;
  version: string;
}

export interface DigestBatch {
  batchId: string;
  expiresAt: string;
  sources: DigestBatchSource[];
}
