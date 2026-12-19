export interface FavoriteFolder {
  id: string;
  title: string;
  parentId: string | null;
  purpose?: string;
}

type FavoriteTarget =
  | { kind: 'url'; url: string; linkCheck?: FavoriteLinkCheck }
  | { kind: 'document'; relPath: string; assetId: string; reviewedVersion?: string };

export interface FavoriteLinkCheck {
  checkedAt: string;
  outcome: 'reachable' | 'gone' | 'unknown';
  status?: number;
}

export interface FavoriteDocumentSource {
  relPath: string;
  assetId: string;
  version: string;
}

export type Favorite = FavoriteTarget & {
  id: string;
  title: string;
  folderId: string | null;
  tags: string[];
  note: string;
  createdAt: string;
  archivedAt?: string;
};

export interface FavoriteCollection {
  folders: FavoriteFolder[];
  items: Favorite[];
}

export interface FavoriteSnapshot extends FavoriteCollection {
  revision: string;
  sources?: Record<string, FavoriteDocumentSource | null>;
}

export function favoriteUrl(raw: string): string {
  const url = new URL(raw.trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('仅支持不含登录凭据的 HTTP 或 HTTPS 网址');
  }
  return url.href;
}
