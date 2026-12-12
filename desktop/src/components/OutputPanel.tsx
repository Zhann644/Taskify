import { useEffect, useId, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { backend, errorMessage } from '../api';
import { TERMINAL_FONT_FAMILY, TERMINAL_THEME } from '../terminalTheme';
import type { Task } from '../types';
import { formatBytes, statusText } from '../utils';
import { Icon } from './Icon';
import { Modal } from './Modal';

const OUTPUT_TAIL_BYTES = 512 * 1024;

interface OutputPanelProps {
  task: Task;
  onClose: () => void;
}

interface OutputInfo {
  total: number;
  truncated: boolean;
}

/**
 * Read-only history for a finished task. Reads the daemon log tail through the
 * existing task_logs command; it never opens an attach socket (409 for
 * non-running tasks) and never sends input.
 */
export function OutputPanel({ task, onClose }: OutputPanelProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState('正在载入…');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<OutputInfo | null>(null);
  const titleId = useId();

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let disposed = false;
    let timer: number | null = null;
    const terminal = new Terminal({
      cursorBlink: false,
      fontSize: 13,
      fontFamily: TERMINAL_FONT_FAMILY,
      scrollback: 20_000,
      disableStdin: true,
      convertEol: true,
      theme: TERMINAL_THEME,
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(host);
    fitAddon.fit();

    const observer = new ResizeObserver(() => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        try {
          fitAddon.fit();
        } catch {
          // 容器还没布局好时忽略。
        }
      }, 80);
    });
    observer.observe(host);

    const load = async (): Promise<void> => {
      try {
        const chunk = await backend.taskLogs(task.id, undefined, OUTPUT_TAIL_BYTES);
        if (disposed) return;
        const truncated = chunk.size > OUTPUT_TAIL_BYTES;
        setInfo({ total: chunk.size, truncated });
        if (chunk.text.length === 0) {
          terminal.write('\x1b[90m（没有输出）\x1b[0m\r\n');
          setStatus('无输出');
        } else {
          terminal.write(chunk.text, () => terminal.scrollToBottom());
          if (!chunk.text.endsWith('\n')) terminal.write('\r\n');
          setStatus(truncated ? '只读 · 仅显示尾部' : '只读');
        }
        window.setTimeout(() => {
          if (disposed) return;
          try {
            fitAddon.fit();
          } catch {
            // 忽略。
          }
          terminal.scrollToBottom();
          terminal.focus();
        }, 60);
      } catch (caught) {
        if (disposed) return;
        setError(errorMessage(caught));
        setStatus('读取失败');
      }
    };

    void load();

    return () => {
      disposed = true;
      if (timer !== null) window.clearTimeout(timer);
      observer.disconnect();
      terminal.dispose();
    };
  }, [task.id]);

  return (
    <Modal
      onClose={onClose}
      labelledBy={titleId}
      className="terminal-panel output-panel"
    >
      <header className="terminal-header">
        <div className="terminal-heading">
          <Icon name="fileText" size={16} />
          <strong id={titleId} title={task.name}>
            输出 · {task.name}
          </strong>
          <span className={`terminal-status${error ? ' terminal-status-error' : ''}`}>{status}</span>
        </div>
        <button
          type="button"
          className="icon-button"
          onClick={onClose}
          aria-label="关闭输出"
          title="关闭输出"
        >
          <Icon name="close" size={18} />
        </button>
      </header>
      {error && <div className="terminal-error">{error}</div>}
      <div className="terminal-host output-host" ref={hostRef} aria-label="任务输出，只读" />
      <footer className="output-footer">
        <span>
          {statusText(task.status)}
          {task.exitCode !== null ? ` · exit ${task.exitCode}` : ''} · 只读，可滚动选择后复制
        </span>
        {info?.truncated && (
          <span>
            共 {formatBytes(info.total)}，仅显示最后 {formatBytes(OUTPUT_TAIL_BYTES)}
          </span>
        )}
      </footer>
    </Modal>
  );
}
