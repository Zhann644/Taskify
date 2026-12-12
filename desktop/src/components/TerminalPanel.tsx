import { useEffect, useId, useRef, useState } from 'react';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { backend, errorMessage } from '../api';
import type { AttachEvent } from '../types';
import { Icon } from './Icon';
import { Modal } from './Modal';

interface TerminalPanelProps {
  taskId: string;
  taskName: string;
  readOnly: boolean;
  onClose: () => void;
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function TerminalPanel({ taskId, taskName, readOnly, onClose }: TerminalPanelProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState('连接中…');
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();

  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | null = null;
    let terminal: Terminal | null = null;
    let fitAddon: FitAddon | null = null;
    let observer: ResizeObserver | null = null;
    let dataSubscription: { dispose: () => void } | null = null;
    let resizeTimer: number | null = null;

    const writeMessage = (message: string): void => {
      terminal?.write(`\r\n\x1b[90m${message}\x1b[0m\r\n`);
    };

    const resize = (): void => {
      if (!terminal || !fitAddon) return;
      try {
        fitAddon.fit();
        void backend.attachResize(terminal.cols, terminal.rows).catch(() => {});
      } catch {
        // 容器还没布局好时忽略。
      }
    };

    const start = async (): Promise<void> => {
      if (!containerRef.current) return;
      terminal = new Terminal({
        cursorBlink: true,
        fontSize: 13,
        fontFamily: '"Cascadia Mono", "JetBrains Mono", Consolas, monospace',
        scrollback: 10_000,
        disableStdin: readOnly,
        theme: {
          background: '#080808',
          foreground: '#eeeeee',
          cursor: '#ffffff',
          selectionBackground: '#55555588',
          black: '#1a1a1a',
          red: '#d0d0d0',
          green: '#b8b8b8',
          yellow: '#c8c8c8',
          blue: '#a8a8a8',
          magenta: '#b0b0b0',
          cyan: '#c0c0c0',
          white: '#f5f5f5',
        },
      });
      fitAddon = new FitAddon();
      terminal.loadAddon(fitAddon);
      terminal.open(containerRef.current);
      fitAddon.fit();
      terminal.focus();

      dataSubscription = terminal.onData((data) => {
        if (!readOnly) {
          void backend.attachInput(data).catch((caught) => setError(errorMessage(caught)));
        }
      });

      unlisten = await listen<AttachEvent>('taskify-attach', (event) => {
        if (disposed || event.payload.taskId !== taskId) return;
        const payload = event.payload;
        if (payload.kind === 'output' && payload.data) {
          terminal?.write(decodeBase64(payload.data));
          return;
        }
        if (payload.kind === 'closed') {
          setStatus('已断开');
          if (payload.reason) writeMessage(`连接已关闭：${payload.reason}`);
          return;
        }
        if (payload.kind === 'error') {
          const message = typeof payload.message === 'string' ? payload.message : 'attach error';
          setError(message);
          setStatus('连接失败');
          return;
        }
        if (payload.kind === 'message') {
          const message = payload.message;
          if (!message || typeof message !== 'object') return;
          const type = String((message as Record<string, unknown>).type ?? '');
          if (type === 'hello') {
            const mode = String((message as Record<string, unknown>).mode ?? 'unknown');
            setStatus(`已连接（${mode}）${readOnly ? ' · 只读' : ''}`);
          } else if (type === 'exit') {
            const exitCode = (message as Record<string, unknown>).exitCode;
            setStatus(`任务已结束${typeof exitCode === 'number' ? ` · exit=${exitCode}` : ''}`);
            writeMessage('任务已结束');
          } else if (type === 'error') {
            const text = String((message as Record<string, unknown>).message ?? 'attach error');
            setError(text);
            writeMessage(`错误：${text}`);
          }
        }
      });

      await backend.attachOpen(taskId, terminal.cols, terminal.rows, readOnly);
      if (disposed) return;
      setStatus('已连接');
      observer = new ResizeObserver(() => {
        if (resizeTimer !== null) window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(resize, 80);
      });
      observer.observe(containerRef.current);
      window.setTimeout(resize, 80);
    };

    void start().catch((caught) => {
      if (disposed) return;
      setError(errorMessage(caught));
      setStatus('连接失败');
    });

    return () => {
      disposed = true;
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      unlisten?.();
      observer?.disconnect();
      dataSubscription?.dispose();
      terminal?.dispose();
      void backend.attachClose().catch(() => {});
    };
  }, [readOnly, taskId]);

  return (
    <Modal
      onClose={onClose}
      labelledBy={titleId}
      className="terminal-panel"
      backdropClassName="terminal-backdrop"
      autoFocus={false}
      trapFocus={false}
      closeOnEscape={false}
      closeOnBackdrop={false}
    >
      <header className="terminal-header">
        <div className="terminal-heading">
          <Icon name="terminal" size={16} />
          <strong id={titleId} title={taskName}>
            终端 · {taskName}
          </strong>
          <span className={`terminal-status${error ? ' terminal-status-error' : ''}`}>{status}</span>
        </div>
        <button
          type="button"
          className="icon-button"
          onClick={onClose}
          aria-label="关闭终端"
          title="关闭终端"
        >
          <Icon name="close" size={18} />
        </button>
      </header>
      {error && <div className="terminal-error">{error}</div>}
      <div className="terminal-host" ref={containerRef} />
    </Modal>
  );
}
