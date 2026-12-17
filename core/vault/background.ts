import { Worker } from 'node:worker_threads';
import type { ScanReport, ScanCache } from './scanner';
import type { PersistedAssetRecord } from '../storage/data-db';

export function scanInBackground(
  root: string,
  entries: PersistedAssetRecord[],
  paths: string[],
  summary: import('../../contracts').ScanSummary | null,
  topDirs: string[],
) {
  const changed = new Set(paths);
  const previous: ScanCache = new Map();
  for (const entry of entries) {
    if (!entry.isMissing && !changed.has(entry.relPath)) {
      const { sizeBytes, mtimeMs, fsIno, fingerprint } = entry;
      previous.set(entry.relPath, { sizeBytes, mtimeMs, fsIno, fingerprint });
    }
  }
  const known =
    paths.length && summary
      ? {
          summary,
          touched: paths,
          topDirs,
          files: entries
            .filter((e) => !e.isMissing)
            .map((e) => ({
              ...e,
              topDir: e.relPath.includes('/') ? e.relPath.split('/')[0] : '',
            })),
        }
      : undefined;
  return new Promise<ScanReport>((resolve, reject) => {
    const worker = new Worker(require.resolve('./scan-worker'), { workerData: { root, previous, known } });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error('Scan worker exited before response: ' + code)));
  });
}
