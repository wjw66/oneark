import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import type { WorkbenchDoc } from '../../../contracts';

function stripDocExtension(relPath: string): string {
  return relPath.replace(/\.(?:md|markdown|mdx|txt|html|pdf)$/i, '');
}

export function createWikilinkCompletionSource(
  getDocs: () => WorkbenchDoc[],
  getCurrentAssetId?: () => string | null,
) {
  return (context: CompletionContext): CompletionResult | null => {
    const line = context.state.doc.lineAt(context.pos);
    const before = line.text.slice(0, context.pos - line.from);
    const match = /\[\[([^\]\n|]*)$/.exec(before);
    if (!match) return null;

    const query = match[1].trim().toLowerCase();
    const replaceFrom = context.pos - match[1].length;
    const afterText = line.text.slice(context.pos - line.from);
    const trailingClosingLen = afterText.startsWith(']]') ? 2 : afterText.startsWith(']') ? 1 : 0;
    const replaceTo = context.pos + trailingClosingLen;

    const allDocs = getDocs().filter((d) => !d.isInbox);
    const currentId = getCurrentAssetId?.() ?? null;

    // Count duplicate titles across folders to disambiguate with [[relPath|title]]
    const titleFreq = new Map<string, number>();
    for (const d of allDocs) {
      const key = d.title.trim().toLowerCase();
      titleFreq.set(key, (titleFreq.get(key) ?? 0) + 1);
    }

    const scored: Array<{ doc: WorkbenchDoc; score: number }> = [];
    for (const doc of allDocs) {
      if (doc.assetId === currentId) continue;
      const lowerTitle = doc.title.toLowerCase();
      const lowerPath = doc.relPath.toLowerCase();
      if (!query) {
        const typeBonus = doc.fileTypeCode === 'md' || doc.fileTypeCode === 'note' ? 20 : 0;
        scored.push({ doc, score: 50 + typeBonus });
        continue;
      }
      if (lowerTitle === query) {
        scored.push({ doc, score: 120 });
      } else if (lowerTitle.startsWith(query)) {
        scored.push({ doc, score: 100 });
      } else if (lowerTitle.includes(query)) {
        scored.push({ doc, score: 80 });
      } else if (lowerPath.includes(query)) {
        scored.push({ doc, score: 60 });
      }
    }

    scored.sort((a, b) => b.score - a.score || b.doc.mtimeMs - a.doc.mtimeMs);
    const top = scored.slice(0, 28);

    const options: Completion[] = top.map(({ doc }) => {
      const hasDupTitle = (titleFreq.get(doc.title.trim().toLowerCase()) ?? 0) > 1;
      const pathNoExt = stripDocExtension(doc.relPath.replaceAll('\\', '/'));
      const wikiBody = hasDupTitle ? `${pathNoExt}|${doc.title}` : doc.title;
      const folderHint = doc.relPath.includes('/')
        ? doc.relPath.slice(0, doc.relPath.lastIndexOf('/'))
        : '根目录';

      return {
        label: doc.title,
        detail: folderHint,
        type: 'text',
        apply(view) {
          const insert = `${wikiBody}]]`;
          view.dispatch({
            changes: { from: replaceFrom, to: replaceTo, insert },
            selection: { anchor: replaceFrom + insert.length },
          });
        },
      };
    });

    return {
      from: replaceFrom,
      to: context.pos,
      filter: false,
      options,
    };
  };
}
