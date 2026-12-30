import type { ReadingPoint } from '../modules/reader/readingLayout';

export type PrimaryView =
  | 'today'
  | 'trash'
  | 'tasks'
  | 'goals'
  | 'files'
  | 'inbox'
  | 'memory'
  | 'runs'
  | 'reviews'
  | 'favorites';

export type SettingsTab = 'general' | 'briefs' | 'vault' | 'data';

export interface WorkbenchNotice {
  text: string;
  tone?: 'info' | 'error';
  actionLabel?: string;
  onAction?: () => void;
}

export type PageKind =
  | 'document'
  | 'brief'
  | 'web'
  | 'history'
  | 'files'
  | 'inbox'
  | 'memory'
  | 'runs'
  | 'goal'
  | 'reviewList'
  | 'settings';

export interface PageEntry {
  kind: PageKind;
  tabId?: string;
  docId?: string;
  briefId?: string;
  webUrl?: string;
  webTitle?: string;
  goalId?: string;
  justReadDocId?: string;
  highlightTerms?: string[];
  fragment?: string;
  savedScrollTop?: number;
  point?: ReadingPoint;
}

export type ModalKind =
  | 'quick'
  | 'favoriteLink'
  | 'newTask'
  | 'question'
  | 'taskDetail'
  | 'reviewDetail'
  | 'deleteTodoConfirm'
  | 'purgeTodoConfirm'
  | 'emptyTrashConfirm'
  | 'closeConfirm'
  | null;
