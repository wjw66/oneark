import fs from 'node:fs';
import path from 'node:path';

export interface PeekFileItem {
  relPath: string;
  name: string;
  ext: string;
  topGroup: string;
  sizeBytes: number;
  mtimeIso: string;
}

export interface VaultPeekData {
  vaultPath: string;
  vaultName: string;
  exists: boolean;
  owner: {
    name: string;
    identity: string;
    goals90d: string[];
    dailyInterests: string[];
    aiOutputStyle: string;
  };
  groups: {
    areas: number;
    projects: number;
    personal: number;
    archive: number;
    totalFiles: number;
  };
  areas: Array<{ name: string; path: string; purpose: string }>;
  htmlArtifacts: PeekFileItem[];
  recentFiles: PeekFileItem[];
  personalDocs: {
    profile: string;
    semantic: string;
    episodic: string;
  };
}

const IGNORED_DIRS = new Set(['.git', '.ark', '.idea', 'node_modules', '.DS_Store']);

export function peekVault(vaultPath: string): VaultPeekData {
  const cleanPath = vaultPath.trim();
  const empty: VaultPeekData = {
    vaultPath: cleanPath,
    vaultName: cleanPath ? path.basename(cleanPath) : '未挂载知识库',
    exists: false,
    owner: {
      name: '个人工作空间',
      identity: '尚未选择知识库目录，可在左下角「设置」中挂载本地目录',
      goals90d: [],
      dailyInterests: [],
      aiOutputStyle: '',
    },
    groups: { areas: 0, projects: 0, personal: 0, archive: 0, totalFiles: 0 },
    areas: [],
    htmlArtifacts: [],
    recentFiles: [],
    personalDocs: { profile: '', semantic: '', episodic: '' },
  };

  if (!cleanPath || !fs.existsSync(cleanPath) || !fs.statSync(cleanPath).isDirectory()) {
    return empty;
  }

  const result: VaultPeekData = {
    ...empty,
    exists: true,
    vaultName: path.basename(cleanPath),
  };

  // Optional .ark/profile.json enrichment (never mandatory!)
  const profilePath = path.join(cleanPath, '.ark', 'profile.json');
  let personalPaths = {
    profile: 'Personal/用户画像.md',
    semantic: 'Personal/语义记忆.md',
    episodic: 'Personal/情景记忆.md',
  };

  if (fs.existsSync(profilePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(profilePath, 'utf-8')) as Record<string, unknown>;
      const owner = (parsed.owner ?? {}) as Record<string, unknown>;
      result.owner = {
        name: typeof owner.name === 'string' && owner.name ? owner.name : result.vaultName,
        identity: typeof owner.identity === 'string' ? owner.identity : '',
        goals90d: Array.isArray(owner.goals_90d)
          ? owner.goals_90d.filter((x): x is string => typeof x === 'string')
          : [],
        dailyInterests: Array.isArray(owner.daily_interests)
          ? owner.daily_interests.filter((x): x is string => typeof x === 'string')
          : [],
        aiOutputStyle:
          typeof owner.ai_output_style === 'string' ? owner.ai_output_style : '',
      };

      if (Array.isArray(parsed.areas)) {
        result.areas = parsed.areas
          .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
          .map((a) => ({
            name: String(a.name ?? ''),
            path: String(a.path ?? ''),
            purpose: String(a.purpose ?? ''),
          }))
          .filter((a) => a.name);
      }

      const personal = (parsed.personal ?? {}) as Record<string, unknown>;
      if (typeof personal.profile === 'string') personalPaths.profile = personal.profile;
      if (typeof personal.semantic === 'string') personalPaths.semantic = personal.semantic;
      if (typeof personal.episodic === 'string') personalPaths.episodic = personal.episodic;
    } catch {
      // Gracefully degrade if profile.json is malformed.
    }
  } else {
    result.owner.name = result.vaultName;
    result.owner.identity = '已按纯目录树自动挂载，零配置文件依赖';
  }

  // Lightweight walk (capped to keep Stage 01 startup instant)
  const files: PeekFileItem[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 5 || files.length >= 600) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const dirent of entries) {
      if (dirent.name.startsWith('.') || IGNORED_DIRS.has(dirent.name)) continue;
      const full = path.join(dir, dirent.name);
      if (dirent.isDirectory()) {
        walk(full, depth + 1);
      } else if (dirent.isFile()) {
        try {
          const st = fs.statSync(full);
          const relPath = path.relative(cleanPath, full).split(path.sep).join('/');
          const topGroup = relPath.includes('/') ? relPath.split('/')[0] : 'Root';
          files.push({
            relPath,
            name: dirent.name,
            ext: path.extname(dirent.name).toLowerCase(),
            topGroup,
            sizeBytes: st.size,
            mtimeIso: st.mtime.toISOString(),
          });
        } catch {
          continue;
        }
      }
    }
  };
  walk(cleanPath, 0);

  for (const f of files) {
    const g = f.topGroup.toLowerCase();
    if (g === 'areas' || f.topGroup === '领域') result.groups.areas += 1;
    else if (g === 'projects' || f.topGroup === '项目') result.groups.projects += 1;
    else if (g === 'personal' || f.topGroup === '个人') result.groups.personal += 1;
    else if (g === 'archive' || g === 'archives' || f.topGroup === '归档') result.groups.archive += 1;
  }
  result.groups.totalFiles = files.length;

  files.sort((a, b) => b.mtimeIso.localeCompare(a.mtimeIso));
  result.htmlArtifacts = files.filter((f) => f.ext === '.html' || f.ext === '.htm').slice(0, 12);
  result.recentFiles = files.slice(0, 40);

  const readPreview = (rel: string): string => {
    const abs = path.resolve(cleanPath, rel);
    if (!abs.startsWith(path.resolve(cleanPath)) || !fs.existsSync(abs)) return '';
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile()) return '';
      return fs.readFileSync(abs, 'utf-8').slice(0, 4000);
    } catch {
      return '';
    }
  };

  result.personalDocs = {
    profile: readPreview(personalPaths.profile),
    semantic: readPreview(personalPaths.semantic),
    episodic: readPreview(personalPaths.episodic),
  };

  return result;
}
