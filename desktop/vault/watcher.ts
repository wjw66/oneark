import fs from 'node:fs';
import { IGNORED_DIR_NAMES } from './codes';

const TEMP_FILE_PATTERNS = [/\.swp$/i, /\.swo$/i, /\.tmp$/i, /\.part$/i, /\.crdownload$/i, /~$/];

export function shouldIgnoreWatchPath(rawFilename: string | Buffer | null | undefined): boolean {
  if (!rawFilename) return false;
  const rel = String(rawFilename).replaceAll('\\', '/').replace(/^\/+/, '');
  if (!rel) return false;
  const segments = rel.split('/');
  const leaf = segments[segments.length - 1] ?? '';
  // Allow lightweight Agent proposal drops in .ark/proposals/*.json (and legacy .ark/handoff/inbox/*.json)
  if (
    !leaf.startsWith('.') &&
    !TEMP_FILE_PATTERNS.some((re) => re.test(leaf)) &&
    (/^\.ark\/proposals\/[^/]+\.json$/i.test(rel) || /^\.ark\/handoff\/inbox\/[^/]+\.json$/i.test(rel))
  ) {
    return false;
  }
  for (const seg of segments) {
    if (!seg) continue;
    if (seg.startsWith('.') || IGNORED_DIR_NAMES.has(seg)) {
      return true;
    }
  }
  return TEMP_FILE_PATTERNS.some((re) => re.test(leaf));
}

export interface VaultWatcherOptions {
  debounceMs?: number;
  onTrigger: (paths: string[]) => void | Promise<void>;
  onError?: (err: unknown) => void;
}

export class VaultWatcher {
  private readonly debounceMs: number;
  private readonly onTrigger: (paths: string[]) => void | Promise<void>;
  private readonly onError?: (err: unknown) => void;
  private watcher: fs.FSWatcher | null = null;
  private poll: ReturnType<typeof setInterval> | null = null;
  private readonly paths = new Set<string>();
  private watchedPath = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private pending = false;

  constructor(options: VaultWatcherOptions) {
    this.debounceMs = options.debounceMs ?? 450;
    this.onTrigger = options.onTrigger;
    this.onError = options.onError;
  }

  getWatchedPath(): string {
    return this.watchedPath;
  }

  isActive(): boolean {
    return Boolean(this.watcher);
  }

  isPolling(): boolean {
    return !!this.poll;
  }

  private fallback(error: unknown): void {
    this.watcher?.close();
    this.watcher = null;
    if (!this.poll && this.watchedPath) {
      this.poll = setInterval(() => {
        void this.flush();
      }, 1500);
      this.poll.unref();
    }
    this.onError?.(error);
  }

  start(vaultRoot: string): boolean {
    this.stop();
    if (!vaultRoot || !fs.existsSync(vaultRoot)) return false;

    try {
      const realRoot = fs.realpathSync(vaultRoot);
      this.watchedPath = realRoot;
      const watcher = fs.watch(realRoot, { recursive: true }, (_eventType, filename) => {
        if (this.watcher !== watcher || shouldIgnoreWatchPath(filename)) return;
        if (filename) this.paths.add(String(filename));
        this.scheduleTrigger();
      });
      watcher.on('error', (err) => {
        if (this.watcher === watcher) this.fallback(err);
      });
      this.watcher = watcher;
      this.watchedPath = realRoot;
      return true;
    } catch (err) {
      this.fallback(err);
      return this.isPolling();
    }
  }

  private scheduleTrigger(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.debounceMs);
  }

  private async flush(): Promise<void> {
    if (!this.watchedPath) return;
    if (this.running) {
      this.pending = true;
      return;
    }
    this.running = true;
    try {
      const paths = Array.from(this.paths);
      this.paths.clear();
      await this.onTrigger(paths);
    } catch (err) {
      this.onError?.(err);
      if (this.watchedPath && !this.poll) this.pending = true;
    } finally {
      this.running = false;
      if (this.pending && this.watchedPath) {
        this.pending = false;
        this.scheduleTrigger();
      }
    }
  }

  stop(): void {
    this.paths.clear();
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending = false;
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // Ignore close error on already-closed FSWatcher.
      }
      this.watcher = null;
    }
    this.watchedPath = '';
  }
}
