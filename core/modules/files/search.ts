import type { DataDb } from '../../storage/data-db';
import { IndexDb, splitSearchTerms } from '../../storage/index-db';
import type { SearchDocHit, WorkbenchSearchResult } from '../../../contracts';
export function queryWorkspace(
  dataDb: DataDb,
  indexDb: IndexDb,
  rawQuery: string,
  options: { includeArchived?: boolean; pathPrefix?: string; excludingInbox?: boolean } = {},
): WorkbenchSearchResult {
  const includeArchived = options.includeArchived ?? true;
  const rawPrefix = String(options.pathPrefix ?? '')
    .replaceAll('\\', '/')
    .replace(/^\/+|\/+$/g, '');

  const terms = splitSearchTerms(rawQuery);

  const allTodos = options.excludingInbox || rawPrefix ? [] : dataDb.listTodos();

  const matchesPrefix = (relPath: string): boolean => {
    if (!rawPrefix) return true;
    const norm = relPath.replaceAll('\\', '/').replace(/^\/+/, '');
    if (rawPrefix === '__root__') {
      return !norm.includes('/');
    }
    return norm === rawPrefix || norm.startsWith(`${rawPrefix}/`);
  };

  if (terms.length === 0) {
    const recent = dataDb
      .listDocs(false)
      .filter(
        (d) =>
          matchesPrefix(d.relPath) &&
          (includeArchived || d.semanticRole !== 'archive') &&
          (!options.excludingInbox || !d.isInbox),
      )
      .slice(0, 4);
    return {
      docs: recent,
      docHits: recent.map((doc) => ({
        doc,
        snippet: '',
        matchedField: 'title',
        isArchived: doc.semanticRole === 'archive',
      })),
      todos: [],
      terms: [],
    };
  }

  const archived = new Set(
    includeArchived
      ? []
      : dataDb
          .listDocs(false)
          .filter((d) => d.semanticRole === 'archive')
          .map((d) => d.assetId),
  );
  const hits = indexDb.search(
    rawQuery,
    300,
    (id, relPath) =>
      matchesPrefix(relPath) &&
      (!options.excludingInbox || !relPath.startsWith('.ark/inbox/')) &&
      (includeArchived || !archived.has(id)),
  );
  const allDocs = dataDb.listDocs(
    false,
    hits.map((h) => h.assetId),
  );
  const docById = new Map(allDocs.map((d) => [d.assetId, d]));
  const activeHits: SearchDocHit[] = [];
  const archivedHits: SearchDocHit[] = [];

  for (const hit of hits) {
    const doc = docById.get(hit.assetId);
    if (!doc) continue;
    if (!matchesPrefix(doc.relPath)) continue;
    const isArchived = doc.semanticRole === 'archive';
    if (isArchived && !includeArchived) continue;
    const entry: SearchDocHit = {
      doc,
      snippet: hit.snippet,
      matchedField: hit.matchedField,
      isArchived,
    };
    if (isArchived) archivedHits.push(entry);
    else activeHits.push(entry);
  }

  const docHits = [...activeHits, ...archivedHits];
  const matchedDocs = docHits.map((h) => h.doc);

  const lowerTerms = terms.map((t) => t.toLowerCase());
  const matchedTodos = allTodos.filter((t) => {
    const hay = `${t.title}\n${t.description}`.toLowerCase();
    return lowerTerms.every((term) => hay.includes(term));
  });

  return {
    docs: matchedDocs,
    docHits,
    todos: matchedTodos,
    terms,
  };
}
