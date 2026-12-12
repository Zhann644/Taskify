import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { Icon } from './Icon';

const INDENT = '  ';

function lineStartOf(value: string, index: number): number {
  return index <= 0 ? 0 : value.lastIndexOf('\n', index - 1) + 1;
}

function lineEndOf(value: string, index: number): number {
  const next = value.indexOf('\n', index);
  return next === -1 ? value.length : next;
}

function outdentLine(line: string): string {
  if (line.startsWith('\t')) return line.slice(1);
  if (line.startsWith(INDENT)) return line.slice(INDENT.length);
  if (line.startsWith(' ')) return line.slice(1);
  return line;
}

interface CodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  placeholder?: string;
  ariaLabel: string;
  disabled?: boolean;
  autoFocus?: boolean;
}

/**
 * Terminal-styled plain-text editor. Kept as a native textarea so selection,
 * accessibility, IME and screen readers keep working; only the small set of
 * shell-editing keys is customised.
 */
export function CodeEditor({
  value,
  onChange,
  onSubmit,
  placeholder,
  ariaLabel,
  disabled = false,
  autoFocus = false,
}: CodeEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingSelection = useRef<{ start: number; end: number } | null>(null);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    const pending = pendingSelection.current;
    if (!textarea || !pending) return;
    pendingSelection.current = null;
    textarea.setSelectionRange(pending.start, pending.end);
  }, [value]);

  const apply = (next: string, start: number, end: number): void => {
    if (next === value) return;
    pendingSelection.current = { start, end };
    onChange(next);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing) return;

    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      onSubmit?.();
      return;
    }

    const textarea = event.currentTarget;
    const current = textarea.value;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;

    if (event.key === 'Tab') {
      event.preventDefault();

      const hasSelection = start !== end;
      const selectionText = current.slice(start, end);

      if (!event.shiftKey && !hasSelection) {
        const next = `${current.slice(0, start)}${INDENT}${current.slice(end)}`;
        apply(next, start + INDENT.length, start + INDENT.length);
        return;
      }

      if (event.shiftKey && !hasSelection) {
        const startLine = lineStartOf(current, start);
        const endLine = lineEndOf(current, start);
        const line = current.slice(startLine, endLine);
        const match = /^(\t| {1,2})/.exec(line);
        if (!match) return;
        const nextLine = line.slice(match[0].length);
        const next = `${current.slice(0, startLine)}${nextLine}${current.slice(endLine)}`;
        const cursor = Math.max(startLine, start - match[0].length);
        apply(next, cursor, cursor);
        return;
      }

      const firstLine = lineStartOf(current, start);
      const lastTouched = hasSelection && selectionText.endsWith('\n') ? end - 1 : end;
      const blockEnd = lineEndOf(current, lastTouched);
      const block = current.slice(firstLine, blockEnd);
      const lines = block.split('\n');
      const nextBlock = lines
        .map((line) => (event.shiftKey ? outdentLine(line) : `${INDENT}${line}`))
        .join('\n');
      const next = `${current.slice(0, firstLine)}${nextBlock}${current.slice(blockEnd)}`;
      apply(next, firstLine, firstLine + nextBlock.length);
      return;
    }

    if (event.key === 'Enter') {
      event.preventDefault();
      const startLine = lineStartOf(current, start);
      const indent = /^[ \t]*/.exec(current.slice(startLine, start))?.[0] ?? '';
      const insert = `\n${indent}`;
      const next = `${current.slice(0, start)}${insert}${current.slice(end)}`;
      const cursor = start + insert.length;
      apply(next, cursor, cursor);
    }
  };

  return (
    <div className={`code-editor${disabled ? ' disabled' : ''}`}>
      <div className="code-editor-bar">
        <Icon name="terminal" size={14} />
        <span>服务器 shell</span>
        {onSubmit && <span className="code-editor-hint">Ctrl+Enter 创建</span>}
      </div>
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        aria-label={ariaLabel}
        rows={5}
        disabled={disabled}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        wrap="off"
        data-autofocus={autoFocus ? true : undefined}
      />
    </div>
  );
}
