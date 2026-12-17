import type { TodoPriority } from '../../../contracts';
const VALID_PRIORITIES = new Set<TodoPriority>(['P0', 'P1', 'P2', 'P3', 'P4']);

export function normalizePriority(raw: string | undefined): TodoPriority {
  const up = String(raw ?? '')
    .trim()
    .toUpperCase() as TodoPriority;
  return VALID_PRIORITIES.has(up) ? up : 'P2';
}

export function normalizeIsoDate(raw: string | undefined): string {
  const s = String(raw ?? '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

export function normalizeProjectName(raw: string | undefined): string {
  return String(raw ?? '')
    .trim()
    .slice(0, 48);
}

export function diffIsoDays(startIso: string, endIso: string): number {
  const s = Date.parse(`${startIso}T12:00:00Z`);
  const e = Date.parse(`${endIso}T12:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return 0;
  return Math.round((e - s) / 86_400_000);
}

export function addDaysToIso(baseIso: string, delta: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + delta);
  return formatLocalIsoDate(dt);
}

export function normalizeTags(raw: string[] | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = String(item ?? '')
      .trim()
      .replace(/^#+/, '')
      .trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean.slice(0, 32));
    if (out.length >= 12) break;
  }
  return out;
}

export function parseTagsJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? normalizeTags(parsed) : [];
  } catch {
    return [];
  }
}

export function normalizeReminderAt(raw: string | undefined): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toISOString();
}

export function formatLocalIsoDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function shiftLocalIsoDate(baseIsoDate: string, days: number, now = new Date()): string {
  const today = formatLocalIsoDate(now);
  const anchor = baseIsoDate && baseIsoDate >= today ? baseIsoDate : today;
  const [y, m, d] = anchor.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + days);
  return formatLocalIsoDate(dt);
}
