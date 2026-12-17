export type LocaleCode = 'zh-CN' | 'en-US';

export type FileTypeCode = 'md' | 'txt' | 'html' | 'pdf' | 'image' | 'audio' | 'video' | 'office' | 'note';

export type ReadStatusCode = 'unknown' | 'unread' | 'read';

export type SemanticRoleCode = 'personal' | 'areas' | 'projects' | 'archive' | 'inbox' | 'custom' | 'root';

export type ToneCode = 'sage' | 'amber' | 'slate' | 'stone' | 'violet';

export type SkipReasonCode =
  | 'ignored_dir'
  | 'hidden_file'
  | 'symlink_escape'
  | 'symlink_loop'
  | 'unreadable'
  | 'unsupported_type';

export type FileFilterCode = 'unread_first' | 'recent_added' | 'unread_only';

export const IGNORED_DIR_NAMES = new Set([
  '.git',
  '.ark',
  '.idea',
  '.vscode',
  '.obsidian',
  '.trash',
  '.agent',
  '.agents',
  '.workbuddy',
  'node_modules',
  '__pycache__',
  '.venv',
  'dist',
  '.DS_Store',
]);

const EXT_TO_FILE_TYPE: Record<string, FileTypeCode> = {
  '.md': 'md',
  '.markdown': 'md',
  '.mdx': 'md',
  '.txt': 'txt',
  '.html': 'html',
  '.htm': 'html',
  '.pdf': 'pdf',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.webp': 'image',
  '.gif': 'image',
  '.svg': 'image',
  '.bmp': 'image',
  '.heic': 'image',
  '.mp3': 'audio',
  '.m4a': 'audio',
  '.wav': 'audio',
  '.ogg': 'audio',
  '.flac': 'audio',
  '.mp4': 'video',
  '.mov': 'video',
  '.webm': 'video',
  '.mkv': 'video',
  '.doc': 'office',
  '.docx': 'office',
  '.xls': 'office',
  '.xlsx': 'office',
  '.ppt': 'office',
  '.pptx': 'office',
  '.csv': 'txt',
  '.json': 'txt',
};

const TEXT_READABLE_TYPES = new Set<FileTypeCode>(['md', 'txt', 'html', 'note']);

export function resolveFileTypeCode(extLower: string): FileTypeCode | null {
  return EXT_TO_FILE_TYPE[extLower] ?? null;
}

export function isTextReadableType(typeCode: FileTypeCode): boolean {
  return TEXT_READABLE_TYPES.has(typeCode);
}

const SEMANTIC_ALIASES: Record<Exclude<SemanticRoleCode, 'custom' | 'root'>, string[]> = {
  personal: [
    'personal',
    'me',
    'profile',
    'self',
    'identity',
    'memory',
    'memories',
    '个人',
    '个人记忆',
    '关于我',
    '我的',
  ],
  areas: [
    'areas',
    'area',
    'domains',
    'domain',
    'topics',
    'topic',
    'knowledge',
    'notes',
    'note',
    'resources',
    'wiki',
    '领域',
    '长期领域',
    '知识',
    '笔记',
    '资料',
  ],
  projects: ['projects', 'project', 'work', 'active', 'sprints', '项目', '项目空间', '实战', '工作'],
  archive: ['archive', 'archives', 'archived', 'cold', 'old', 'history', '归档', '冷库', '历史归档', '旧档'],
  inbox: ['inbox', 'captures', 'capture', 'unsorted', 'triage', '随手记', '收件箱', '收集箱', '暂存', '快记'],
};

const ALIAS_LOOKUP = new Map<string, SemanticRoleCode>();
for (const [role, aliases] of Object.entries(SEMANTIC_ALIASES)) {
  for (const alias of aliases) {
    ALIAS_LOOKUP.set(alias.toLowerCase(), role as SemanticRoleCode);
  }
}

export function stripLeadingOrderPrefix(dirName: string): string {
  return dirName
    .trim()
    .replace(/^(\[?\d+\]?[\s._\-·、]+)+/, '')
    .trim();
}

export function inferSemanticRole(dirName: string): SemanticRoleCode {
  const raw = dirName.trim().toLowerCase();
  if (ALIAS_LOOKUP.has(raw)) {
    return ALIAS_LOOKUP.get(raw)!;
  }
  const stripped = stripLeadingOrderPrefix(dirName).toLowerCase();
  if (stripped && ALIAS_LOOKUP.has(stripped)) {
    return ALIAS_LOOKUP.get(stripped)!;
  }
  return 'custom';
}

const ROLE_DEFAULT_TONE: Record<SemanticRoleCode, ToneCode> = {
  areas: 'sage',
  projects: 'amber',
  personal: 'slate',
  archive: 'stone',
  inbox: 'violet',
  root: 'stone',
  custom: 'sage',
};

const CUSTOM_TONE_CYCLE: ToneCode[] = ['sage', 'amber', 'slate', 'stone', 'violet'];

export function resolveContainerTone(role: SemanticRoleCode, customIndex = 0): ToneCode {
  if (role === 'custom') {
    return CUSTOM_TONE_CYCLE[customIndex % CUSTOM_TONE_CYCLE.length];
  }
  return ROLE_DEFAULT_TONE[role];
}

export function normalizeLocale(input: unknown, fallback: LocaleCode = 'zh-CN'): LocaleCode {
  if (input === 'zh-CN' || input === 'en-US') return input;
  return fallback;
}
