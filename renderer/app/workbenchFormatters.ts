import type { ComputedRef } from 'vue';
import type {
  FileFilterCode,
  FileTypeCode,
  LocaleCode,
  SemanticRoleCode,
  SkipReasonCode,
  ToneCode,
  WorkbenchDoc,
  WorkbenchReview,
  WorkbenchTodo,
} from '../../contracts';
import { labelDocContainer, labelFileType, labelReadStatus } from '../i18n';

export const FILTER_CODES: FileFilterCode[] = ['recent_added', 'unread_first', 'unread_only'];

export const SKIP_REASON_CODES: SkipReasonCode[] = [
  'ignored_dir',
  'hidden_file',
  'unsupported_type',
  'symlink_escape',
  'symlink_loop',
  'unreadable',
];

export const ROLE_OPTIONS: SemanticRoleCode[] = [
  'areas',
  'projects',
  'personal',
  'archive',
  'inbox',
  'custom',
];

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function docToneClass(typeCode: FileTypeCode): string {
  if (typeCode === 'md' || typeCode === 'txt') return '';
  if (typeCode === 'pdf' || typeCode === 'office') return 'clay';
  if (typeCode === 'html' || typeCode === 'image') return 'blue';
  return 'violet';
}

export function artifactToneClass(tone: ToneCode): string {
  if (tone === 'amber') return 'clay';
  if (tone === 'slate') return 'blue';
  if (tone === 'violet') return 'violet';
  return '';
}

export function reviewIcon(cat: WorkbenchReview['categoryCode']): { icon: string; tone: string } {
  if (cat === 'memory') return { icon: 'book', tone: 'violet' };
  if (cat === 'knowledge') return { icon: 'file', tone: 'blue' };
  if (cat === 'task') return { icon: 'tasks', tone: 'clay' };
  if (cat === 'capture') return { icon: 'box', tone: 'blue' };
  return { icon: 'flag', tone: 'clay' };
}

export function highlightTermsParts(text: string, terms: string[]): Array<{ text: string; hit: boolean }> {
  const cleaned = terms
    .map((term) => term.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!cleaned.length || !text) return [{ text, hit: false }];
  const re = new RegExp(`(${cleaned.join('|')})`, 'gi');
  const out: Array<{ text: string; hit: boolean }> = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (match.index > lastIdx) {
      out.push({ text: text.slice(lastIdx, match.index), hit: false });
    }
    out.push({ text: match[0], hit: true });
    lastIdx = match.index + match[0].length;
    if (match[0].length === 0) re.lastIndex += 1;
  }
  if (lastIdx < text.length) {
    out.push({ text: text.slice(lastIdx), hit: false });
  }
  return out.length ? out : [{ text, hit: false }];
}

export function createWorkbenchFormatters(options: {
  locale: ComputedRef<LocaleCode>;
  sampleDay: ComputedRef<string>;
  tr: (key: string, params?: Record<string, string | number>) => string;
}) {
  const { locale, sampleDay, tr } = options;

  function docMeta(doc: WorkbenchDoc): string {
    const area = labelDocContainer(locale.value, doc);
    const ftype = labelFileType(locale.value, doc.fileTypeCode);
    const parts = [area, ftype];
    if (doc.readStatus === 'unread') {
      parts.push(labelReadStatus(locale.value, 'unread'));
    }
    return parts.join(' · ');
  }

  function isLate(todo: WorkbenchTodo): boolean {
    return !todo.done && Boolean(todo.dueDate) && todo.dueDate < sampleDay.value;
  }

  function todoSubLabel(todo: WorkbenchTodo): string {
    if (todo.status === 'cancelled') return tr('todos.cancelled');
    if (todo.done) return tr('todos.done');
    const parts: string[] = [];
    const base = todo.subtitle || (todo.dueDate ? todo.dueDate : '');
    if (base) {
      parts.push((isLate(todo) ? tr('todos.overduePrefix') : '') + base);
    }
    if (todo.reminderAt) {
      const ms = Date.parse(todo.reminderAt);
      if (Number.isFinite(ms)) {
        const d = new Date(ms);
        const pad = (n: number) => String(n).padStart(2, '0');
        parts.push(
          `🔔 ${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`,
        );
      }
    }
    if (todo.subtasks?.length) {
      const doneCount = todo.subtasks.filter((s) => s.done).length;
      parts.push(`${doneCount}/${todo.subtasks.length}`);
    }
    if (todo.tags?.length) {
      parts.push(
        todo.tags
          .slice(0, 2)
          .map((tg) => `#${tg}`)
          .join(' '),
      );
    }
    return parts.length ? parts.join(' · ') : tr('todos.pending');
  }

  return { docMeta, isLate, todoSubLabel };
}
