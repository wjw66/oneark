import { Compartment, EditorState } from '@codemirror/state';
import {
  EditorView,
  drawSelection,
  dropCursor,
  highlightSpecialChars,
  keymap,
  placeholder as cmPlaceholder,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, bracketMatching, syntaxHighlighting } from '@codemirror/language';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { searchKeymap } from '@codemirror/search';
import { tags } from '@lezer/highlight';
import type { WorkbenchDoc } from '../../../contracts';
import { createLivePreviewExtension } from './livePreviewExtension';
import {
  createMarkdownEditorKeymap,
  runEditorFormatCommand,
  type EditorFormatCommand,
} from './markdownCommands';
import { createWikilinkCompletionSource } from './wikilinkCompletion';

export type CmRenderVariant = 'live' | 'source' | 'plain';

export interface CreateHybridEditorOptions {
  parent: HTMLElement;
  initialContent: string;
  variant: CmRenderVariant;
  placeholder?: string;
  readOnly?: boolean;
  getDocs: () => WorkbenchDoc[];
  getCurrentAssetId: () => string | null;
  resolveImageSrc?: (href: string) => string | null;
  onChange: (nextContent: string) => void;
  onSaveNow: () => void;
  onNavigateLink?: (target: string, kind: 'wiki' | 'markdown' | 'external') => void;
  onPasteImage?: (dataUrl: string, mimeType: string) => Promise<string | null>;
}

export interface HybridEditorHandle {
  view: EditorView;
  getContent: () => string;
  setContent: (next: string, preserveCursor?: boolean) => void;
  setVariant: (variant: CmRenderVariant) => void;
  setReadOnly: (readOnly: boolean) => void;
  runFormat: (cmd: EditorFormatCommand) => void;
  insertAtCursor: (text: string) => void;
  focus: () => void;
  destroy: () => void;
}

const onearkMarkdownHighlight = HighlightStyle.define([
  { tag: tags.heading1, class: 'cm-tok-h1' },
  { tag: tags.heading2, class: 'cm-tok-h2' },
  { tag: tags.heading3, class: 'cm-tok-h3' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], class: 'cm-tok-h4' },
  { tag: tags.strong, class: 'cm-tok-strong' },
  { tag: tags.emphasis, class: 'cm-tok-em' },
  { tag: tags.strikethrough, class: 'cm-tok-strike' },
  { tag: tags.monospace, class: 'cm-tok-code' },
  { tag: [tags.link, tags.url], class: 'cm-tok-link' },
  { tag: tags.quote, class: 'cm-tok-quote' },
  { tag: [tags.processingInstruction, tags.meta, tags.punctuation], class: 'cm-tok-meta' },
]);

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read clipboard image'));
    reader.readAsDataURL(blob);
  });
}

export function createHybridEditor(options: CreateHybridEditorOptions): HybridEditorHandle {
  const variantCompartment = new Compartment();
  const readOnlyCompartment = new Compartment();
  let suppressChangeCallback = false;

  const buildVariantExtension = (variant: CmRenderVariant) => {
    if (variant === 'plain') {
      return [];
    }
    const mdBase = [
      markdown({ base: markdownLanguage }),
      syntaxHighlighting(onearkMarkdownHighlight),
      autocompletion({
        override: [createWikilinkCompletionSource(options.getDocs, options.getCurrentAssetId)],
        activateOnTyping: true,
        icons: false,
      }),
    ];
    if (variant === 'live') {
      return [
        ...mdBase,
        createLivePreviewExtension({
          resolveImageSrc: options.resolveImageSrc,
          onNavigateLink: options.onNavigateLink,
        }),
      ];
    }
    return mdBase;
  };

  const pasteHandler = EditorView.domEventHandlers({
    paste(event, view) {
      if (!options.onPasteImage || view.state.readOnly) return false;
      const items = event.clipboardData?.items;
      if (!items) return false;
      let imageFile: File | null = null;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          imageFile = item.getAsFile();
          if (imageFile) break;
        }
      }
      if (!imageFile) return false;

      event.preventDefault();
      const file = imageFile;
      const mimeType = file.type || 'image/png';
      void (async () => {
        const dataUrl = await readBlobAsDataUrl(file);
        if (!dataUrl) return;
        const markdownRelPath = await options.onPasteImage!(dataUrl, mimeType);
        if (!markdownRelPath) return;
        const pos = view.state.selection.main.head;
        const mdImg = `![](${markdownRelPath})`;
        view.dispatch({
          changes: { from: pos, to: pos, insert: mdImg },
          selection: { anchor: pos + mdImg.length },
        });
      })();
      return true;
    },
  });

  const state = EditorState.create({
    doc: options.initialContent,
    extensions: [
      EditorView.lineWrapping,
      highlightSpecialChars(),
      history(),
      drawSelection(),
      dropCursor(),
      bracketMatching(),
      closeBrackets(),
      options.placeholder ? cmPlaceholder(options.placeholder) : [],
      readOnlyCompartment.of(EditorState.readOnly.of(Boolean(options.readOnly))),
      variantCompartment.of(buildVariantExtension(options.variant)),
      keymap.of([
        ...createMarkdownEditorKeymap(options.onSaveNow),
        ...closeBracketsKeymap,
        ...completionKeymap,
        ...searchKeymap,
        ...historyKeymap,
        indentWithTab,
        ...defaultKeymap,
      ]),
      pasteHandler,
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !suppressChangeCallback) {
          options.onChange(update.state.doc.toString());
        }
      }),
    ],
  });

  const view = new EditorView({
    state,
    parent: options.parent,
  });

  return {
    view,
    getContent: () => view.state.doc.toString(),
    setContent(next: string, preserveCursor = true) {
      const current = view.state.doc.toString();
      if (current === next) return;
      const prevHead = view.state.selection.main.head;
      suppressChangeCallback = true;
      try {
        view.dispatch({
          changes: { from: 0, to: current.length, insert: next },
          selection: preserveCursor
            ? { anchor: Math.min(prevHead, next.length) }
            : { anchor: 0 },
        });
      } finally {
        suppressChangeCallback = false;
      }
    },
    setVariant(variant: CmRenderVariant) {
      view.dispatch({
        effects: variantCompartment.reconfigure(buildVariantExtension(variant)),
      });
    },
    setReadOnly(readOnly: boolean) {
      view.dispatch({
        effects: readOnlyCompartment.reconfigure(EditorState.readOnly.of(readOnly)),
      });
    },
    runFormat(cmd: EditorFormatCommand) {
      runEditorFormatCommand(view, cmd);
    },
    insertAtCursor(text: string) {
      const pos = view.state.selection.main.head;
      view.dispatch({
        changes: { from: pos, to: pos, insert: text },
        selection: { anchor: pos + text.length },
      });
      view.focus();
    },
    focus() {
      view.focus();
    },
    destroy() {
      view.destroy();
    },
  };
}
