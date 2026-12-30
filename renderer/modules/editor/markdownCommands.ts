import type { EditorView, KeyBinding } from '@codemirror/view';
import { EditorSelection } from '@codemirror/state';
import { startCompletion } from '@codemirror/autocomplete';

export type EditorFormatCommand =
  | 'bold'
  | 'italic'
  | 'strike'
  | 'code'
  | 'highlight'
  | 'link'
  | 'wikilink'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'bullet'
  | 'ordered'
  | 'task'
  | 'quote'
  | 'codeblock'
  | 'hr';

export function toggleInlineWrap(view: EditorView, marker: string): boolean {
  const { state } = view;
  const len = marker.length;
  const tx = state.changeByRange((range) => {
    const selected = state.sliceDoc(range.from, range.to);
    // Case 1: markers are immediately outside selection
    const outerBefore = range.from >= len ? state.sliceDoc(range.from - len, range.from) : '';
    const outerAfter =
      range.to + len <= state.doc.length ? state.sliceDoc(range.to, range.to + len) : '';
    if (outerBefore === marker && outerAfter === marker) {
      return {
        changes: [
          { from: range.from - len, to: range.from, insert: '' },
          { from: range.to, to: range.to + len, insert: '' },
        ],
        range: EditorSelection.range(range.from - len, range.to - len),
      };
    }

    // Case 2: markers are inside selection
    if (selected.length >= len * 2 && selected.startsWith(marker) && selected.endsWith(marker)) {
      const inner = selected.slice(len, selected.length - len);
      return {
        changes: { from: range.from, to: range.to, insert: inner },
        range: EditorSelection.range(range.from, range.from + inner.length),
      };
    }

    // Case 3: wrap selection or insert empty pair with cursor inside
    const insert = `${marker}${selected}${marker}`;
    return {
      changes: { from: range.from, to: range.to, insert },
      range: range.empty
        ? EditorSelection.cursor(range.from + len)
        : EditorSelection.range(range.from + len, range.from + len + selected.length),
    };
  });
  view.dispatch(tx);
  view.focus();
  return true;
}

export function insertMarkdownLink(view: EditorView): boolean {
  const { state } = view;
  const range = state.selection.main;
  const selected = state.sliceDoc(range.from, range.to);
  if (/^https?:\/\//i.test(selected.trim())) {
    const label = '链接标题';
    const insert = `[${label}](${selected.trim()})`;
    view.dispatch({
      changes: { from: range.from, to: range.to, insert },
      selection: EditorSelection.range(range.from + 1, range.from + 1 + label.length),
    });
  } else {
    const label = selected || '链接文本';
    const urlPlaceholder = 'https://';
    const insert = `[${label}](${urlPlaceholder})`;
    const urlStart = range.from + label.length + 3;
    view.dispatch({
      changes: { from: range.from, to: range.to, insert },
      selection: EditorSelection.range(urlStart, urlStart + urlPlaceholder.length),
    });
  }
  view.focus();
  return true;
}

export function insertWikilinkTrigger(view: EditorView): boolean {
  const { state } = view;
  const range = state.selection.main;
  const selected = state.sliceDoc(range.from, range.to).trim();
  if (selected) {
    const insert = `[[${selected}]]`;
    view.dispatch({
      changes: { from: range.from, to: range.to, insert },
      selection: EditorSelection.cursor(range.from + insert.length),
    });
    view.focus();
    return true;
  }
  view.dispatch({
    changes: { from: range.from, to: range.to, insert: '[[]]' },
    selection: EditorSelection.cursor(range.from + 2),
  });
  view.focus();
  setTimeout(() => {
    startCompletion(view);
  }, 0);
  return true;
}

export function toggleLineHeading(view: EditorView, level: 1 | 2 | 3): boolean {
  const { state } = view;
  const range = state.selection.main;
  const line = state.doc.lineAt(range.from);
  const targetPrefix = `${'#'.repeat(level)} `;
  const match = /^( {0,3}#{1,6}[ \t]+)(.*)$/.exec(line.text);
  let nextText: string;
  if (match) {
    const existingLevel = match[1].trim().length;
    nextText = existingLevel === level ? match[2] : `${targetPrefix}${match[2]}`;
  } else {
    nextText = `${targetPrefix}${line.text}`;
  }
  const delta = nextText.length - line.text.length;
  view.dispatch({
    changes: { from: line.from, to: line.to, insert: nextText },
    selection: EditorSelection.cursor(Math.max(line.from, range.head + delta)),
  });
  view.focus();
  return true;
}

export function toggleLinePrefix(
  view: EditorView,
  kind: 'bullet' | 'ordered' | 'task' | 'quote',
): boolean {
  const { state } = view;
  const range = state.selection.main;
  const startLine = state.doc.lineAt(range.from).number;
  const endLine = state.doc.lineAt(range.to).number;

  const changes: Array<{ from: number; to: number; insert: string }> = [];
  let orderCounter = 1;

  for (let ln = startLine; ln <= endLine; ln++) {
    const line = state.doc.line(ln);
    const text = line.text;

    if (kind === 'quote') {
      const m = /^(\s*>\s?)(.*)$/.exec(text);
      changes.push({
        from: line.from,
        to: line.to,
        insert: m ? m[2] : `> ${text}`,
      });
    } else if (kind === 'task') {
      const taskM = /^(\s*)([-+*]|\d+[.)])\s+\[[ xX]\]\s?(.*)$/.exec(text);
      const listM = /^(\s*)(?:[-+*]|\d+[.)])\s+(.*)$/.exec(text);
      if (taskM) {
        changes.push({ from: line.from, to: line.to, insert: `${taskM[1]}${taskM[3]}` });
      } else if (listM) {
        changes.push({ from: line.from, to: line.to, insert: `${listM[1]}- [ ] ${listM[2]}` });
      } else {
        changes.push({ from: line.from, to: line.to, insert: `- [ ] ${text}` });
      }
    } else if (kind === 'bullet') {
      const bulletM = /^(\s*)[-+*]\s+(?!\[[ xX]\])(.*)$/.exec(text);
      changes.push({
        from: line.from,
        to: line.to,
        insert: bulletM ? `${bulletM[1]}${bulletM[2]}` : `- ${text}`,
      });
    } else if (kind === 'ordered') {
      const ordM = /^(\s*)\d+[.)]\s+(?!\[[ xX]\])(.*)$/.exec(text);
      changes.push({
        from: line.from,
        to: line.to,
        insert: ordM ? `${ordM[1]}${ordM[2]}` : `${orderCounter++}. ${text}`,
      });
    }
  }

  view.dispatch({ changes });
  view.focus();
  return true;
}

export function insertCodeBlock(view: EditorView): boolean {
  const { state } = view;
  const range = state.selection.main;
  const selected = state.sliceDoc(range.from, range.to);
  const line = state.doc.lineAt(range.from);
  const needsLeadingNewline = range.from > line.from ? '\n' : '';
  const body = selected || '';
  const insert = `${needsLeadingNewline}\`\`\`\n${body}\n\`\`\`\n`;
  const cursorOffset = needsLeadingNewline.length + 3; // Position right after ``` so user can type language or press Down
  view.dispatch({
    changes: { from: range.from, to: range.to, insert },
    selection: EditorSelection.cursor(
      selected ? range.from + needsLeadingNewline.length + 4 + body.length : range.from + cursorOffset,
    ),
  });
  view.focus();
  return true;
}

export function insertHorizontalRule(view: EditorView): boolean {
  const { state } = view;
  const range = state.selection.main;
  const line = state.doc.lineAt(range.from);
  const prefix = line.text.trim() ? '\n\n' : '';
  const insert = `${prefix}---\n`;
  view.dispatch({
    changes: { from: range.from, to: range.to, insert },
    selection: EditorSelection.cursor(range.from + insert.length),
  });
  view.focus();
  return true;
}

export function runEditorFormatCommand(view: EditorView, cmd: EditorFormatCommand): boolean {
  switch (cmd) {
    case 'bold':
      return toggleInlineWrap(view, '**');
    case 'italic':
      return toggleInlineWrap(view, '*');
    case 'strike':
      return toggleInlineWrap(view, '~~');
    case 'code':
      return toggleInlineWrap(view, '`');
    case 'highlight':
      return toggleInlineWrap(view, '==');
    case 'link':
      return insertMarkdownLink(view);
    case 'wikilink':
      return insertWikilinkTrigger(view);
    case 'h1':
      return toggleLineHeading(view, 1);
    case 'h2':
      return toggleLineHeading(view, 2);
    case 'h3':
      return toggleLineHeading(view, 3);
    case 'bullet':
      return toggleLinePrefix(view, 'bullet');
    case 'ordered':
      return toggleLinePrefix(view, 'ordered');
    case 'task':
      return toggleLinePrefix(view, 'task');
    case 'quote':
      return toggleLinePrefix(view, 'quote');
    case 'codeblock':
      return insertCodeBlock(view);
    case 'hr':
      return insertHorizontalRule(view);
  }
}

/**
 * Smart Enter continuation for Markdown lists, task checkboxes, and blockquotes.
 * Pressing Enter on an empty list/task/quote marker exits the list cleanly.
 */
export function smartMarkdownEnter(view: EditorView): boolean {
  const { state } = view;
  if (!state.selection.main.empty) return false;
  const pos = state.selection.main.head;
  const line = state.doc.lineAt(pos);
  // Only trigger when cursor is at or near end of line (or on empty marker line)
  const before = line.text.slice(0, pos - line.from);
  const after = line.text.slice(pos - line.from);

  // 1. Empty task / list / quote item -> exit list cleanly!
  if (
    after.trim() === '' &&
    (/^(\s*(?:[-+*]|\d+[.)])\s+\[[ xX]\]\s*)$/.test(before) ||
      /^(\s*(?:[-+*]|\d+[.)])\s+)$/.test(before) ||
      /^(\s*>\s*)$/.test(before))
  ) {
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: '' },
      selection: EditorSelection.cursor(line.from),
    });
    return true;
  }

  // 2. Non-empty task list item -> continue with unchecked checkbox
  const taskMatch = /^(\s*)([-+*]|\d+[.)])(\s+)\[[ xX]\](\s+)(.+)$/.exec(before);
  if (taskMatch) {
    const indent = taskMatch[1];
    const marker = /^\d/.test(taskMatch[2])
      ? `${Number.parseInt(taskMatch[2], 10) + 1}${taskMatch[2].replace(/^\d+/, '')}`
      : taskMatch[2];
    const cont = `\n${indent}${marker}${taskMatch[3]}[ ] `;
    view.dispatch({
      changes: { from: pos, to: pos, insert: cont },
      selection: EditorSelection.cursor(pos + cont.length),
    });
    return true;
  }

  // 3. Non-empty unordered list item
  const bulletMatch = /^(\s*[-+*]\s+)(.+)$/.exec(before);
  if (bulletMatch) {
    const cont = `\n${bulletMatch[1]}`;
    view.dispatch({
      changes: { from: pos, to: pos, insert: cont },
      selection: EditorSelection.cursor(pos + cont.length),
    });
    return true;
  }

  // 4. Non-empty ordered list item
  const orderedMatch = /^(\s*)(\d+)([.)]\s+)(.+)$/.exec(before);
  if (orderedMatch) {
    const nextNum = Number.parseInt(orderedMatch[2], 10) + 1;
    const cont = `\n${orderedMatch[1]}${nextNum}${orderedMatch[3]}`;
    view.dispatch({
      changes: { from: pos, to: pos, insert: cont },
      selection: EditorSelection.cursor(pos + cont.length),
    });
    return true;
  }

  return false;
}

export function createMarkdownEditorKeymap(onSaveNow: () => void): KeyBinding[] {
  return [
    {
      key: 'Mod-s',
      preventDefault: true,
      run: () => {
        onSaveNow();
        return true;
      },
    },
    {
      key: 'Mod-b',
      preventDefault: true,
      run: (view) => toggleInlineWrap(view, '**'),
    },
    {
      key: 'Mod-i',
      preventDefault: true,
      run: (view) => toggleInlineWrap(view, '*'),
    },
    {
      key: 'Mod-e',
      preventDefault: true,
      run: (view) => toggleInlineWrap(view, '`'),
    },
    {
      key: 'Mod-k',
      preventDefault: true,
      run: (view) => insertMarkdownLink(view),
    },
    {
      key: 'Mod-Shift-s',
      preventDefault: true,
      run: (view) => toggleInlineWrap(view, '~~'),
    },
    {
      key: 'Enter',
      run: (view) => smartMarkdownEnter(view),
    },
  ];
}
