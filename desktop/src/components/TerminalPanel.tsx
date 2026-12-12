import { useEffect, useRef, useState } from 'react';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { backend, errorMessage } from '../api';
import type { AttachEvent } from '../types';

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
  const [status, setStatus] = useState('connecting…');
  const [error, setError] = useState<string | null>(null);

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
          background: '#0b1120',
          foreground: '#d7e2f0',
          cursor: '#60a5fa',
          selectionBackground: '#1d4ed855',
          black: '#1e293b',
          red: '#f87171',
          green: '#4ade80',
          yellow: '#facc15',
          blue: '#60a5fa',
          magenta: '#c084fc',
          cyan: '#22d3ee',
          white: '#e2e8f0',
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
          setStatus('closed');
          if (payload.reason) writeMessage(`connection closed: ${payload.reason}`);
          return;
        }
        if (payload.kind === 'error') {
          const message = typeof payload.message === 'string' ? payload.message : 'attach error';
          setError(message);
          setStatus('error');
          return;
        }
        if (payload.kind === 'message') {
          const message = payload.message;
          if (!message || typeof message !== 'object') return;
          const type = String((message as Record<string, unknown>).type ?? '');
          if (type === 'hello') {
            const mode = String((message as Record<string, unknown>).mode ?? 'unknown');
            setStatus(`attached (${mode})${readOnly ? ' · read-only' : ''}`);
          } else if (type === 'exit') {
            const exitCode = (message as Record<string, unknown>).exitCode;
            setStatus(`task exited${typeof exitCode === 'number' ? ` · exit=${exitCode}` : ''}`);
            writeMessage('task exited');
          } else if (type === 'error') {
            const text = String((message as Record<string, unknown>).message ?? 'attach error');
            setError(text);
            writeMessage(`error: ${text}`);
          }
        }
      });

      await backend.attachOpen(taskId, terminal.cols, terminal.rows, readOnly);
      if (disposed) return;
      setStatus('attached');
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
      setStatus('failed');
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
    <div className="modal-backdrop terminal-backdrop">
      <section className="terminal-panel">
        <header className="terminal-header">
          <div>
            <strong>Terminal · {taskName}</strong>
            <span className={`terminal-status${error ? ' terminal-status-error' : ''}`}>{status}</span>
          </div>
          <button type="button" className="button button-ghost" onClick={onClose}>
            Close
          </button>
        </header>
        {error && <div className="terminal-error">{error}</div>}
        <div className="terminal-host" ref={containerRef} />
      </section>
    </div>
  );
}
