import type {
  DirectoryContainer,
  FileFilterCode,
  FileTypeCode,
  LocaleCode,
  ReadStatusCode,
  SemanticRoleCode,
  SkipReasonCode,
  WorkbenchDoc,
} from '../contracts';

type Messages = Record<string, string>;

import * as shared from './modules/shared/messages';
import * as files from './modules/files/messages';
import * as capture from './modules/capture/messages';
import * as memory from './modules/memory/messages';
import * as tasks from './modules/tasks/messages';
import * as settings from './modules/settings/messages';
import * as goals from './modules/goals/messages';
const ZH_CN: Messages = { ...shared.ZH_CN, ...files.ZH_CN, ...capture.ZH_CN, ...memory.ZH_CN, ...tasks.ZH_CN, ...settings.ZH_CN, ...goals.ZH_CN };
const EN_US: Messages = { ...shared.EN_US, ...files.EN_US, ...capture.EN_US, ...memory.EN_US, ...tasks.EN_US, ...settings.EN_US, ...goals.EN_US };
const DICTS: Record<LocaleCode, Messages> = {
  'zh-CN': ZH_CN,
  'en-US': EN_US,
};

export function t(
  locale: LocaleCode,
  key: string,
  params?: Record<string, string | number>,
): string {
  const dict = DICTS[locale] ?? ZH_CN;
  let text = dict[key] ?? ZH_CN[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}

export function labelContainer(locale: LocaleCode, container: DirectoryContainer): string {
  if (container.label) return container.label;
  return t(locale, `role.${container.semanticRole}`);
}

export function labelDocContainer(locale: LocaleCode, doc: WorkbenchDoc): string {
  if (doc.isInbox || doc.containerCode === 'inbox') {
    return t(locale, 'role.inbox');
  }
  if (doc.containerLabel) return doc.containerLabel;
  return t(locale, `role.${doc.semanticRole}`);
}

export function labelFileType(locale: LocaleCode, code: FileTypeCode): string {
  return t(locale, `ftype.${code}`);
}

export function labelReadStatus(locale: LocaleCode, code: ReadStatusCode): string {
  return t(locale, `read.${code}`);
}

export function labelSemanticRole(locale: LocaleCode, code: SemanticRoleCode): string {
  return t(locale, `role.${code}`);
}

export function labelSkipReason(locale: LocaleCode, code: SkipReasonCode): string {
  return t(locale, `skip.${code}`);
}

export function labelFilter(locale: LocaleCode, code: FileFilterCode): string {
  return t(locale, `filter.${code}`);
}

export function effectiveDocTimeMs(doc: Pick<WorkbenchDoc, 'firstSeenAt' | 'mtimeMs'>): number {
  const firstMs = doc.firstSeenAt ? Date.parse(doc.firstSeenAt) : NaN;
  const mtime = Number(doc.mtimeMs) || 0;
  if (Number.isFinite(firstMs) && firstMs > 0) {
    if (!mtime || firstMs <= mtime + 1000) return firstMs;
    return mtime;
  }
  return mtime;
}

export function compareDocsByCreatedTime(a: WorkbenchDoc, b: WorkbenchDoc): number {
  const diff = effectiveDocTimeMs(b) - effectiveDocTimeMs(a);
  if (diff !== 0) return diff;
  return a.title.localeCompare(b.title, 'zh-CN', { numeric: true, sensitivity: 'base' });
}

export function formatDocTime(locale: LocaleCode, doc: WorkbenchDoc): string {
  if (doc.displayTimeHint) return doc.displayTimeHint;
  const ts = effectiveDocTimeMs(doc);
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const pad = (n: number) => String(n).padStart(2, '0');
  if (sameDay) {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return locale === 'en-US' ? 'Yesterday' : '昨天';
  }
  if (d.getFullYear() === now.getFullYear()) {
    return locale === 'en-US'
      ? `${d.getMonth() + 1}/${d.getDate()}`
      : `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  }
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function formatTimeGreeting(
  locale: LocaleCode,
  displayName: string,
  now: Date = new Date(),
): string {
  const hour = now.getHours();
  let key: string;
  if (hour >= 5 && hour < 12) {
    key = 'greeting.morning';
  } else if (hour >= 12 && hour < 14) {
    key = 'greeting.noon';
  } else if (hour >= 14 && hour < 18) {
    key = 'greeting.afternoon';
  } else {
    key = 'greeting.evening';
  }
  const base = t(locale, key);
  const cleanName = displayName.trim();
  if (!cleanName) return base;
  return locale === 'en-US' ? `${base}, ${cleanName}` : `${base}，${cleanName}`;
}
