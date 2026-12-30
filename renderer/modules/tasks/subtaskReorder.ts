export interface SubtaskDropTarget {
  parentTaskId: string;
  targetSubtaskId: string;
  position: 'before' | 'after';
  orderedIds: string[];
}

export function buildReorderedSubtaskIds(
  currentIds: string[],
  sourceId: string,
  targetId: string,
  position: 'before' | 'after',
): string[] | null {
  if (!sourceId || !targetId || currentIds.length < 2) return null;
  if (sourceId === targetId) return null;
  if (!currentIds.includes(sourceId) || !currentIds.includes(targetId)) return null;

  const remaining = currentIds.filter((id) => id !== sourceId);
  const targetIdx = remaining.indexOf(targetId);
  if (targetIdx < 0) return null;

  const insertAt = position === 'before' ? targetIdx : targetIdx + 1;
  const nextIds = [...remaining.slice(0, insertAt), sourceId, ...remaining.slice(insertAt)];
  const changed = nextIds.some((id, idx) => id !== currentIds[idx]);
  return changed ? nextIds : null;
}

export function hitTestSubtaskList(
  listEl: HTMLElement | null,
  rowSelector: string,
  parentTaskId: string,
  currentIds: string[],
  sourceId: string,
  clientX: number,
  probeY: number,
): SubtaskDropTarget | null {
  if (!listEl || currentIds.length < 2) return null;
  const listRect = listEl.getBoundingClientRect();
  if (
    clientX < listRect.left - 96 ||
    clientX > listRect.right + 96 ||
    probeY < listRect.top - 56 ||
    probeY > listRect.bottom + 56
  ) {
    return null;
  }

  const rows = Array.from(listEl.querySelectorAll<HTMLElement>(rowSelector)).filter(
    (el) => Boolean(el.dataset.subtaskId),
  );
  if (rows.length < 2) return null;

  let chosenRow = rows[0];
  let chosenRect = chosenRow.getBoundingClientRect();
  let position: 'before' | 'after' = 'before';

  const firstRect = rows[0].getBoundingClientRect();
  const lastRow = rows[rows.length - 1];
  const lastRect = lastRow.getBoundingClientRect();

  if (probeY < firstRect.top) {
    chosenRow = rows[0];
    chosenRect = firstRect;
    position = 'before';
  } else if (probeY > lastRect.bottom) {
    chosenRow = lastRow;
    chosenRect = lastRect;
    position = 'after';
  } else {
    let bestDist = Infinity;
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      const midY = (rect.top + rect.bottom) / 2;
      const dist = Math.abs(probeY - midY);
      if (dist < bestDist) {
        bestDist = dist;
        chosenRow = row;
        chosenRect = rect;
        position = probeY < midY ? 'before' : 'after';
      }
    }
  }

  const targetSubtaskId = chosenRow.dataset.subtaskId || '';
  if (!targetSubtaskId || targetSubtaskId === sourceId) return null;

  let orderedIds = buildReorderedSubtaskIds(currentIds, sourceId, targetSubtaskId, position);
  if (!orderedIds && probeY >= chosenRect.top - 2 && probeY <= chosenRect.bottom + 2) {
    const altPosition: 'before' | 'after' = position === 'before' ? 'after' : 'before';
    const altIds = buildReorderedSubtaskIds(currentIds, sourceId, targetSubtaskId, altPosition);
    if (altIds) {
      position = altPosition;
      orderedIds = altIds;
    }
  }
  if (!orderedIds) return null;

  return {
    parentTaskId,
    targetSubtaskId,
    position,
    orderedIds,
  };
}

export function captureSubtaskTops(
  listEl: HTMLElement | null,
  rowSelector: string,
): Map<string, number> {
  const tops = new Map<string, number>();
  if (!listEl || typeof listEl.querySelectorAll !== 'function') return tops;
  for (const row of listEl.querySelectorAll<HTMLElement>(rowSelector)) {
    const id = row.dataset?.subtaskId;
    if (id && typeof row.getBoundingClientRect === 'function') {
      tops.set(id, row.getBoundingClientRect().top);
    }
  }
  return tops;
}

export function playSubtaskFlipAnimation(
  listEl: HTMLElement | null,
  rowSelector: string,
  prevTops: Map<string, number>,
): void {
  if (!listEl || !prevTops.size || typeof window === 'undefined') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  if (typeof listEl.querySelectorAll !== 'function') return;

  for (const row of listEl.querySelectorAll<HTMLElement>(rowSelector)) {
    const id = row.dataset?.subtaskId;
    if (!id || typeof row.animate !== 'function' || typeof row.getBoundingClientRect !== 'function') {
      continue;
    }
    const prevTop = prevTops.get(id);
    if (prevTop === undefined) continue;
    const deltaY = prevTop - row.getBoundingClientRect().top;
    if (Math.abs(deltaY) < 1.5) continue;
    try {
      row.animate(
        [
          { transform: `translate3d(0, ${deltaY.toFixed(1)}px, 0)` },
          { transform: 'translate3d(0, 0, 0)' },
        ],
        {
          duration: 190,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        },
      );
    } catch {
      // Ignore Web Animations API errors in restricted test environments.
    }
  }
}
