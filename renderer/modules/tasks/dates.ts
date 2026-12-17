export function parseYmd(iso: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0);
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0);
}

export function formatYmd(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDays(baseIso: string, delta: number): string {
  const d = parseYmd(baseIso);
  d.setDate(d.getDate() + delta);
  return formatYmd(d);
}

export function diffDays(startIso: string, endIso: string): number {
  const s = parseYmd(startIso).getTime();
  const e = parseYmd(endIso).getTime();
  return Math.round((e - s) / 86_400_000);
}

export function formatShortDate(ymd: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(ymd);
  return m ? `${Number(m[1])}/${Number(m[2])}` : ymd;
}
