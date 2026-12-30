import type {
  FileTypeCode,
  LocaleCode,
  ReadStatusCode,
  SemanticRoleCode,
  SkipReasonCode,
  ToneCode,
} from './codes';

export type {
  FileFilterCode,
  FileTypeCode,
  LocaleCode,
  ReadStatusCode,
  SemanticRoleCode,
  SkipReasonCode,
  ToneCode,
} from './codes';

export interface ApiResponse<T> {
  isSuccess: boolean;
  data: T | null;
  errorCode: string;
  errorMsg: string;
}

export type ExternalEditor = 'typora' | 'obsidian' | 'default';
export type CloseBehavior = 'ask' | 'tray' | 'quit';
export type WorkspaceMode = 'demo' | 'real';

export interface AppConfig {
  activeVaultPath: string;
  uiDir: string;
  uiSnapshotsDir: string;
  externalEditor: ExternalEditor;
  globalHotkey: string;
  closeToTray: boolean;
  closeBehavior: CloseBehavior;
  locale: LocaleCode;
  displayName: string;
}

export interface PreferencesPatch {
  externalEditor?: ExternalEditor;
  globalHotkey?: string;
  closeToTray?: boolean;
  closeBehavior?: CloseBehavior;
  locale?: LocaleCode;
  displayName?: string;
}

export interface UiSnapshotInfo {
  snapshotId: string;
  reason: string;
  createdAt: string;
  fileCount: number;
  buildId: string;
}

export interface UiReadyPayload {
  appVersion: string;
  buildId: string;
  timestamp: string;
}

export interface DataDbHealth {
  path: string;
  schemaVersion: number;
  sizeBytes: number;
  assetStateCount: number;
  settingsCount: number;
  activityCount: number;
  journalMode: string;
}

export interface IndexDbHealth {
  path: string;
  schemaVersion: number;
  sizeBytes: number;
  docCount: number;
  rebuiltOnOpen: boolean;
  rebuildReason: string | null;
  lastRebuiltAt: string;
  tokenizerStrategy: string;
}

export interface DirectoryContainer {
  containerCode: string;
  relPath: string; // Disk top-level dir name (e.g. '02-areas', 'Books'), or '' for root/logical
  label: string; // Disk dir name for custom/real dirs, empty when renderer translates by code
  semanticRole: SemanticRoleCode;
  toneCode: ToneCode;
  fileCount: number;
  unreadCount: number;
  source: 'override' | 'profile' | 'heuristic' | 'discovered' | 'system';
  isEmpty: boolean;
}

export interface ScanSkipSample {
  relPath: string;
  reasonCode: SkipReasonCode;
}

export interface ScanSummary {
  scannedAt: string;
  elapsedMs: number;
  isBaselineScan: boolean;
  totalPhysicalFiles: number;
  totalSupported: number;
  newlyDiscovered: number;
  renamedCount: number;
  missingCount: number;
  skippedTotal: number;
  skippedByReason: Record<SkipReasonCode, number>;
  skippedSamples: ScanSkipSample[];
  containerCount: number;
}

export interface WorkspaceHealth {
  connected: boolean;
  mode: WorkspaceMode;
  vaultPath: string;
  workspaceId: string;
  arkDir: string;
  readOnly?: boolean;
  dataDb: DataDbHealth;
  indexDb: IndexDbHealth;
  lastScan: ScanSummary | null;
}

export interface WorkbenchDoc {
  assetId: string;
  relPath: string;
  title: string;
  containerCode: string;
  containerLabel: string;
  semanticRole: SemanticRoleCode;
  fileTypeCode: FileTypeCode;
  readStatus: ReadStatusCode;
  mtimeMs: number;
  firstSeenAt: string;
  sizeBytes: number;
  body: string;
  isInbox: boolean;
  capturePreview?: string;
  captureKind?: QuickCaptureKind | '';
  captureUrl?: string;
  displayTimeHint?: string; // Optional demo display override only
}

export type QuickCaptureKind = 'text' | 'link' | 'file' | 'image';

export interface QuickCaptureInput {
  requestId: string;
  kind: QuickCaptureKind;
  text?: string;
  url?: string;
  title?: string;
  sourceFilePaths?: string[];
  imageDataUrl?: string;
  imageMimeType?: string;
}

export interface QuickCaptureResult {
  indexPending?: boolean;
  docs: WorkbenchDoc[];
  deduplicated: boolean;
}

export type TodoStatusCode = 'active' | 'done' | 'cancelled';
export type TodoPriority = 'P0' | 'P1' | 'P2' | 'P3' | 'P4';
export type TodoDeferPreset = '15m' | '1h' | 'tomorrow' | 'next_week';
export type NotificationPermissionHint = 'granted' | 'unknown' | 'denied' | 'unsupported';

export interface TodoSubtask {
  projectId?: string;
  version?: number;
  subtaskId: string;
  taskId: string;
  title: string;
  done: boolean;
  sortOrder: number;
  status?: TodoStatusCode;
  priority?: TodoPriority;
  description?: string;
  startDate?: string;
  dueDate?: string;
  projectName?: string;
  tags?: string[];
  reminderAt?: string;
  reminderNotifiedFor?: string;
  completedAt?: string;
  cancelledAt?: string;
  deletedAt?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface WorkbenchTodo {
  projectId?: string;
  version?: number;
  taskId: string;
  parentId?: string; // '' or undefined for top-level tasks; parent taskId for subtasks
  parentTitle?: string; // Optional display hint for subtasks / Trash view
  title: string;
  subtitle: string;
  done: boolean;
  status: TodoStatusCode;
  priority: TodoPriority; // P0 (highest) .. P4 (lowest), default P2
  description: string;
  startDate: string; // YYYY-MM-DD or '' (optional start date for timeline span)
  dueDate: string; // YYYY-MM-DD or ''
  projectName: string; // Optional lightweight project group ('' = ungrouped)
  tags: string[];
  reminderAt: string; // ISO 8601 timestamp or ''
  reminderNotifiedFor: string; // Last notified reminderAt snapshot (dedup key)
  completedAt: string;
  cancelledAt: string;
  deletedAt?: string;
  createdAt?: string;
  updatedAt?: string;
  subtasks: TodoSubtask[];
}

export interface DeleteTodoResult {
  deleted: WorkbenchTodo;
  promotedTodos: WorkbenchTodo[];
}

export interface TodoCreateInput {
  projectId?: string;
  title: string;
  priority?: TodoPriority;
  startDate?: string;
  dueDate?: string;
  projectName?: string;
  description?: string;
  tags?: string[];
  reminderAt?: string;
}

export interface TodoPatch {
  projectId?: string;
  title?: string;
  priority?: TodoPriority;
  startDate?: string;
  dueDate?: string;
  projectName?: string;
  description?: string;
  tags?: string[];
  reminderAt?: string;
  status?: TodoStatusCode;
}

export interface ReminderFiredPayload {
  taskId: string;
  title: string;
  dueDate: string;
  reminderAt: string;
  nativeDelivered: boolean;
  nativeReason: string;
}

export interface NotificationStatusPayload {
  supported: boolean;
  permissionHint: NotificationPermissionHint;
  lastError: string;
}

export type ReviewCategoryCode = 'memory' | 'knowledge' | 'goal' | 'task' | 'capture';

export type ReviewStatus =
  | 'pending'
  | 'deferred'
  | 'accepted'
  | 'rejected'
  | 'rolled_back'
  | 'conflict';

export type ReviewOperationCode =
  | 'create_task'
  | 'update_memory'
  | 'append_note'
  | 'digest_capture'
  | 'update_goal'
  | 'general';

export type ReviewDecisionAction = 'accept' | 'edit_accept' | 'reject' | 'defer' | 'reopen';

export type MemoryChangeType = 'fact_change' | 'view_evolution' | 'correction' | 'preference';

export interface WorkbenchReview {
  reviewId: string;
  title: string;
  categoryCode: ReviewCategoryCode;
  suggestion: string;
  evidence: string;
  beforeText: string;
  status: ReviewStatus;
  runId?: string;
  actionId?: string;
  operation?: ReviewOperationCode;
  memoryChangeType?: MemoryChangeType;
  targetPath?: string;
  targetSection?: string;
  expectedVersion?: string;
  impactScope?: string;
  payloadJson?: string;
  editedSuggestion?: string;
  dedupeKey?: string;
  decisionNote?: string;
  decidedAt?: string;
  appliedAt?: string;
  createdAt?: string;
  canRollback?: boolean;
}

export type BriefSuggestionReasonCode = 'existing_brief_folder' | 'area_domain_folder' | 'vault_fallback';

export interface BriefDirSuggestion {
  relPath: string;
  domainLabel: string;
  reasonCode: BriefSuggestionReasonCode;
  alreadyConfigured: boolean;
}

export interface WorkbenchBrief {
  briefId: string;
  reportDate: string; // YYYY-MM-DD (authoritative local report date)
  dateLabel: string;
  shortDate: string;
  title: string;
  subLabel: string;
  domainLabel: string; // Derived domain/area name (e.g. "AI技术")
  relPath: string; // Vault-relative path for real disk briefs ('' for demo)
  sourceKind: 'disk' | 'demo';
  bodyHtml: string; // Non-empty only for demo; disk briefs stream via oneark-preview://brief/
  isToday: boolean;
  mtimeMs?: number;
}

export interface WorkbenchArtifact {
  artifactId: string;
  title: string;
  subtitle: string;
  iconName: string;
  toneCode: ToneCode;
  targetDocId: string;
  runId?: string;
  relPath?: string;
  sourceIds?: string[];
  isAgentGenerated?: boolean;
  createdAt?: string;
}

export type DreamRunStatus = 'running' | 'completed' | 'partial' | 'failed';

export interface DreamRunRecord {
  runId: string;
  attempt: number;
  actor: string;
  status: DreamRunStatus;
  summary: string;
  errorMessage: string;
  sourceVersions: Record<string, string>;
  processedCount: number;
  skippedCount: number;
  failedCount: number;
  artifactCount: number;
  proposalCount: number;
  startedAt: string;
  finishedAt: string;
  createdAt: string;
}

export interface DreamPromptCard {
  questionId: string;
  runId: string;
  text: string;
  contextHint: string;
  answerText: string;
  status: 'open' | 'answered' | 'dismissed';
  createdAt: string;
  updatedAt: string;
}

export interface CaptureDigestRecord {
  digestId: string;
  captureAssetId: string;
  targetDocPath: string;
  summary: string;
  diffSummary: string;
  reviewId: string;
  status: 'pending_review' | 'digested' | 'dismissed';
  createdAt: string;
  updatedAt: string;
}

export interface ActivityLogRecord {
  eventId: string;
  actor: string;
  action: string;
  targetId: string;
  payload: Record<string, unknown> | null;
  createdAt: string;
}

export interface DreamActivitySnapshot {
  runs: DreamRunRecord[];
  artifacts: WorkbenchArtifact[];
  promptCards: DreamPromptCard[];
  recentActivities: ActivityLogRecord[];
  inboxPendingCount: number;
}

export interface DreamHandoffArtifactOutput {
  kind: 'artifact';
  assetId?: string;
  path: string;
  title?: string;
  subtitle?: string;
  sourceId?: string;
  sourceIds?: string[];
  toneCode?: ToneCode;
  iconName?: string;
}

export interface DreamHandoffProposalOutput {
  kind: 'proposal';
  actionId: string;
  operation: ReviewOperationCode;
  categoryCode?: ReviewCategoryCode;
  title: string;
  suggestion: string;
  evidence?: string;
  beforeText?: string;
  sourceId?: string;
  targetPath?: string;
  targetSection?: string;
  expectedVersion?: string;
  impactScope?: string;
  dedupeKey?: string;
  payload?: Record<string, unknown>;
}

export interface DreamHandoffPromptCardOutput {
  kind: 'prompt_card';
  questionId: string;
  text: string;
  contextHint?: string;
}

export interface DreamHandoffActivityOutput {
  kind: 'activity';
  eventId?: string;
  result: string;
  assetId?: string;
  detail?: string;
}

export interface DreamHandoffCaptureDigestOutput {
  kind: 'capture_digest';
  digestId?: string;
  captureAssetId: string;
  targetDocPath: string;
  summary: string;
  diffSummary?: string;
  reviewActionId?: string;
}

export type DreamHandoffOutput =
  | DreamHandoffArtifactOutput
  | DreamHandoffProposalOutput
  | DreamHandoffPromptCardOutput
  | DreamHandoffActivityOutput
  | DreamHandoffCaptureDigestOutput;

export interface DreamHandoffPayload {
  schemaVersion: 1;
  workspaceId: string;
  runId: string;
  attempt: number;
  actor?: string;
  skillName?: string;
  ruleVersion?: string;
  summary?: string;
  status?: DreamRunStatus;
  errorMessage?: string;
  sourceVersions?: Record<string, string>;
  failedSources?: Array<{ sourceId: string; sourceVersion: string; reason: string }>;
  outputs: DreamHandoffOutput[];
}

export interface DreamHandoffIngestResult {
  runId: string;
  attempt: number;
  status: DreamRunStatus;
  acceptedArtifacts: number;
  acceptedProposals: number;
  skippedDuplicates: number;
  skippedRejected: number;
  captureDigests: number;
  promptCards: number;
  warnings: string[];
}

export interface DreamScanInboxResult {
  scannedFiles: number;
  processedFiles: number;
  failedFiles: number;
  results: DreamHandoffIngestResult[];
  errors: Array<{ fileName: string; code: string; message: string }>;
}

export interface DreamIncrementalItem {
  sourceId: string;
  relPath: string;
  title: string;
  sourceVersion: string;
  reason: 'new' | 'modified' | 'retry_failed';
  previousError?: string;
  isInbox: boolean;
}

export interface DreamIncrementalManifest {
  workspaceId: string;
  skillName: string;
  ruleVersion: string;
  generatedAt: string;
  items: DreamIncrementalItem[];
  skippedUnchangedCount: number;
  skippedAgentGeneratedCount: number;
  retryCount: number;
}

export interface ReviewDecisionInput {
  reviewId: string;
  action: ReviewDecisionAction;
  editedSuggestion?: string;
  decisionNote?: string;
}

export interface ReviewDecisionResult {
  review: WorkbenchReview;
  appliedTaskId?: string;
  updatedRelPath?: string;
  conflictReason?: string;
  rollbackAvailable: boolean;
}

export interface WorkbenchReflection {
  questionId: string;
  tag: string;
  questionText: string;
  answerText: string;
}

export interface WorkbenchGoal {
  title: string;
  stage: string;
  nextStep: string;
  pendingNote: string;
  linkedDocId: string;
}

export const GOAL_STAGES = [
  'exploring', 'defined', 'in_progress', 'paused', 'adjusting', 'achieved', 'abandoned',
] as const;
export const GOAL_HORIZONS = ['', 'short', 'medium', 'long', 'vision'] as const;
export type GoalStage = (typeof GOAL_STAGES)[number];
export type GoalHorizon = (typeof GOAL_HORIZONS)[number];

export interface GoalFields {
  title: string;
  stage: GoalStage;
  horizon: GoalHorizon;
  dueDate: string;
  reasonDocId: string;
}

export interface GoalRecord extends GoalFields {
  goalId: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export type GoalCreateInput = Pick<GoalFields, 'title'> & Partial<Omit<GoalFields, 'title'>>;

export interface GoalUpdateInput {
  goalId: string;
  expectedVersion: number;
  patch: Partial<GoalFields>;
  changeReasonDocId?: string;
}

export interface GoalChange {
  version: number;
  before: GoalFields | null;
  after: GoalFields;
  reasonDocId: string;
  actor: CommandContext['actor'];
  changedAt: string;
}

export const MILESTONE_STATUSES = ['planned', 'achieved', 'cancelled'] as const;
export type MilestoneStatus = (typeof MILESTONE_STATUSES)[number];

export interface MilestoneFields {
  title: string;
  goalId: string | null;
  dueDate: string;
  status: MilestoneStatus;
}

export interface MilestoneRecord extends MilestoneFields {
  milestoneId: string;
  version: number;
}

export type MilestoneCreateInput = Pick<MilestoneFields, 'title'> & Partial<Omit<MilestoneFields, 'title'>>;

export interface MilestoneUpdateInput {
  milestoneId: string;
  expectedVersion: number;
  patch: Partial<MilestoneFields>;
}

export interface GoalLinkInput {
  goalId: string;
  kind: 'document' | 'task';
  targetId: string;
  linked: boolean;
}

export interface GoalOverview {
  goals: GoalRecord[];
  milestones: MilestoneRecord[];
  focusedGoalIds: string[];
  documents: Array<{ goalId: string; assetId: string; title: string; available: boolean }>;
  tasks: Array<{ goalId: string; taskId: string }>;
  legacyGoal: WorkbenchGoal | null;
  legacyImported: boolean;
}

export interface WorkbenchSnapshot {
  mode: WorkspaceMode;
  sampleDay: string;
  containers: DirectoryContainer[];
  docs: WorkbenchDoc[];
  todos: WorkbenchTodo[];
  deletedTodos: WorkbenchTodo[];
  documentTrash?: RemovedDocument[];
  reviews: WorkbenchReview[];
  briefs: WorkbenchBrief[];
  artifacts: WorkbenchArtifact[];
  reflection: WorkbenchReflection;
  goal: WorkbenchGoal;
  goalOverview?: GoalOverview;
  scanSummary: ScanSummary | null;
  projectSuggestions: string[];
  briefSourceDirs: string[];
  recommendedBriefDirs: BriefDirSuggestion[];
  displayName: string;
}

export type SearchMatchField = 'title' | 'path' | 'body';

export type MemoryLayerCode = 'profile' | 'semantic' | 'episodic' | 'extra';

export type MemoryBlockKind =
  | 'identity'
  | 'ai_style'
  | 'semantic_section'
  | 'cognition_domain'
  | 'active_tasks'
  | 'decision'
  | 'feedback'
  | 'generic';

export interface MemoryKeyValue {
  label: string;
  value: string;
}

export interface MemoryDecisionFields {
  choice?: string;
  reason?: string;
  abandoned?: string;
  outcome?: string;
  status?: string;
}

export interface MemoryBlock {
  sourceHash: string;
  blockId: string;
  docId: string;
  relPath: string;
  docTitle: string;
  layer: MemoryLayerCode;
  kind: MemoryBlockKind;
  headingLevel: 2 | 3;
  headingLine: string;
  title: string;
  rawBody: string; // Pure Markdown lines below the heading (what the inline block editor edits!)
  startLine: number; // 0-based inclusive line index in source Markdown
  endLine: number; // 0-based exclusive line index in source Markdown
  mtimeMs: number;
  keyValues: MemoryKeyValue[];
  bullets: string[];
  paragraphs: string[];
  decisionDate?: string;
  decisionFields?: MemoryDecisionFields;
  isPending: boolean;
  isMetaSection: boolean;
}

export interface MemoryDocSummary {
  docId: string;
  relPath: string;
  title: string;
  layer: MemoryLayerCode;
  fileTypeCode: FileTypeCode;
  mtimeMs: number;
  updatedAtLabel: string;
  blockCount: number;
}

export interface MemoryPortraitFacet {
  label: string;
  value: string;
  blockId?: string;
}

export interface MemoryPortraitSummary {
  profileName: string;
  headline: string;
  metaLine: string;
  bio: string;
  focusNow: string;
  focusBlockId: string;
  tags: string[];
  quadrants: MemoryPortraitFacet[];
  editProfileBlockId: string;
}

export interface PersonalMemorySnapshot {
  mode: WorkspaceMode;
  hasPersonalDir: boolean;
  totalDocs: number;
  totalBlocks: number;
  latestUpdatedMs: number;
  identityTags: string[];
  aiStylePills: string[];
  portrait: MemoryPortraitSummary;
  profileDoc: MemoryDocSummary | null;
  semanticDoc: MemoryDocSummary | null;
  episodicDoc: MemoryDocSummary | null;
  profileBlocks: MemoryBlock[];
  semanticBlocks: MemoryBlock[];
  cognitionDomains: MemoryBlock[];
  episodicTaskBlocks: MemoryBlock[];
  decisions: MemoryBlock[];
  feedbackBlocks: MemoryBlock[];
  extraDocs: MemoryDocSummary[];
  allDocs: MemoryDocSummary[];
}

export interface UpdateMemoryBlockInput {
  expectedHash?: string;
  docId: string;
  relPath: string;
  expectedMtimeMs: number;
  startLine: number;
  endLine: number;
  headingLevel?: 2 | 3;
  newTitle?: string;
  newBody: string;
}

export interface SearchDocHit {
  doc: WorkbenchDoc;
  snippet: string;
  matchedField: SearchMatchField;
  isArchived: boolean;
}

export interface WorkbenchSearchResult {
  docs: WorkbenchDoc[];
  docHits: SearchDocHit[];
  todos: WorkbenchTodo[];
  terms: string[];
}

export interface VaultRenamedAsset {
  assetId: string;
  oldRelPath: string;
  newRelPath: string;
}

export interface CatalogUpdate {
  workspaceId: string;
  docs: WorkbenchDoc[];
  containers: DirectoryContainer[];
  projectSuggestions: string[];
  briefs: WorkbenchBrief[];
  recommendedBriefDirs: BriefDirSuggestion[];
  scanSummary: ScanSummary | null;
}

export interface VaultChangeEvent {
  foldersChanged?: boolean;
  workspaceId?: string;
  addedIds: string[];
  updatedIds: string[];
  renamed: VaultRenamedAsset[];
  missingIds: string[];
  summary: ScanSummary;
}

export interface OpenFileResult {
  opened: boolean;
  usedEditor: ExternalEditor;
  fallbackAvailable?: boolean;
}

export interface RescanResult {
  summary: ScanSummary;
  health: WorkspaceHealth;
  snapshot: WorkbenchSnapshot;
}

export interface AppStatePayload {
  config: AppConfig;
  platform: NodeJS.Platform;
  appVersion: string;
  activeBuildId: string;
  workspace: WorkspaceHealth | null;
  workspaceError: { code: string; message: string } | null;
}

export interface BackupResult {
  backupPath: string;
  sizeBytes: number;
  createdAt: string;
  verified: boolean;
}

export interface RebuildIndexResult {
  elapsedMs: number;
  health: IndexDbHealth;
}

export function ok<T>(data: T): ApiResponse<T> {
  return { isSuccess: true, data, errorCode: '', errorMsg: '' };
}

export function fail<T = null>(errorCode: string, errorMsg: string): ApiResponse<T> {
  return { isSuccess: false, data: null, errorCode, errorMsg };
}

export interface ReaderSkinPack {
  id: string;
  name: string;
  fileName: string;
  colorScheme: 'light' | 'dark';
  cssText: string;
  valid: boolean;
  warning?: string;
}

export interface CommandContext {
  workspaceId: string;
  requestId: string;
  actor: 'user' | 'cli' | 'system';
  expectedVersion?: number;
}

// M4-04 (022-document-editor): Obsidian-style hybrid editor & vault file lifecycle contracts
export type DocEditorMode = 'read' | 'live' | 'split' | 'source';

export interface CreateVaultDocInput {
  dirRelPath?: string;
  fileName: string;
  ext?: 'md' | 'txt';
  initialBody?: string;
  autoRename?: boolean;
}

export interface CreateVaultFolderInput {
  parentRelPath?: string;
  folderName: string;
}

export interface CreateVaultFolderResult {
  relPath: string;
  containers: DirectoryContainer[];
}

export interface DocConflictPayload {
  diskContent: string;
  diskMtimeMs: number;
  diskHash: string;
}

export interface SaveVaultDocInput {
  assetId: string;
  content: string;
  expectedMtimeMs?: number;
  expectedHash?: string;
  sessionBaselineHash?: string;
  forceOverwrite?: boolean;
}

export interface SaveVaultDocResult {
  saved: boolean;
  doc: WorkbenchDoc;
  sha256: string;
  sessionBaselineHash: string;
  conflict?: DocConflictPayload;
}

export interface RestoreDocRevisionInput {
  assetId: string;
  revisionHash: string;
}

export interface ToggleDocTaskInput {
  assetId: string;
  taskIndex: number;
  checked: boolean;
  expectedMtimeMs?: number;
  expectedHash?: string;
}

export interface RenameVaultDocInput {
  assetId: string;
  newName: string;
  targetDirRelPath?: string;
}

export interface RenameVaultFolderInput {
  folderRelPath: string;
  newFolderName: string;
}

export interface RenameVaultFolderResult {
  oldRelPath: string;
  newRelPath: string;
  movedCount: number;
  renamed: VaultRenamedAsset[];
  containers: DirectoryContainer[];
}

export interface RemovedDocument {
  assetId: string;
  title: string;
  relPath: string;
  isInbox: boolean;
  removedAt: string;
  local: boolean;
  cleared?: boolean;
}

export interface RemovalPreview {
  token?: string;
  reason?: string;
}

export interface TrashVaultDocResult {
  assetId: string;
  relPath: string;
  revisionHash: string;
  containers: DirectoryContainer[];
}

export interface SavePastedImageInput {
  docAssetId: string;
  dataUrl: string;
  mimeType?: string;
}

export interface SavePastedImageResult {
  markdownRelPath: string;
  vaultRelPath: string;
  imageDoc: WorkbenchDoc;
}
