export interface FavoriteFolder {
  id: string;
  title: string;
  parentId: string | null;
  purpose?: string;
}

type FavoriteTarget =
  | { kind: 'url'; url: string }
  | { kind: 'document'; relPath: string; assetId: string };

export type Favorite = FavoriteTarget & {
  id: string;
  title: string;
  folderId: string | null;
  tags: string[];
  note: string;
  createdAt: string;
};

export interface FavoriteCollection {
  folders: FavoriteFolder[];
  items: Favorite[];
}

export interface FavoriteSnapshot extends FavoriteCollection {
  revision: string;
}

export function favoriteUrl(raw: string): string {
  const url = new URL(raw.trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('仅支持不含登录凭据的 HTTP 或 HTTPS 网址');
  }
  return url.href;
}
