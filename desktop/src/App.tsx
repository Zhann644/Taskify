import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { backend, errorMessage, isTauriRuntime } from './api';
import { CreateTaskModal } from './components/CreateTaskModal';
import { Settings } from './components/Settings';
import { TerminalPanel } from './components/TerminalPanel';
import type {
  ConfigView,
  EventsStatus,
  ServerEvent,
  ServerInfo,
  Task,
  UnitDetail,
  UnitSummary,
} from './types';
import { isTerminalStatus } from './types';
import {
  commandText,
  formatDate,
  formatDuration,
  formatRelative,
  statusClass,
  statusLabel,
  timeoutLabel,
  truncate,
} from './utils';

type View = 'tasks' | 'units' | 'settings';

const EMPTY_CONFIG: ConfigView = { serverUrl: null, hasToken: false };

export default function App() {
  const tauri = isTauriRuntime();
  const [config, setConfig] = useState<ConfigView | null>(null);
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [connected, setConnected] = useState(false);
  const [eventsStatus, setEventsStatus] = useState<string>('offline');
  const [view, setView] = useState<View>('tasks');
  const [tasks, setTasks] = useState<Task[]>([]);
  const [units, setUnits] = useState<UnitSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [selectedUnitKey, setSelectedUnitKey] = useState<string | null>(null);
  const [selectedUnit, setSelectedUnit] = useState<UnitDetail | null>(null);
  const [logs, setLogs] = useState('');
  const [follow, setFollow] = useState(true);
  const [query, setQuery] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [createUnit, setCreateUnit] = useState<string | null>(null);
  const [terminalTask, setTerminalTask] = useState<Task | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const selectedRef = useRef<string | null>(null);
  const logRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    selectedRef.current = selectedId;
  }, [selectedId]);

  const refreshTasks = useCallback(async (): Promise<void> => {
    try {
      const list = await backend.listTasks();
      list.sort((a, b) => {
        const running = Number(a.status !== 'running') - Number(b.status !== 'running');
        if (running !== 0) return running;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
      setTasks(list);
      const current = selectedRef.current;
      if (current && !list.some((task) => task.id === current)) {
        setSelectedId(null);
      }
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }, []);

  const refreshUnits = useCallback(async (): Promise<void> => {
    try {
      setUnits(await backend.listUnits());
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }, []);

  const loadLogs = useCallback(async (id: string): Promise<void> => {
    try {
      const chunk = await backend.taskLogs(id, undefined, 256 * 1024);
      setLogs(chunk.text);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }, []);

  const connect = useCallback(async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setEventsStatus('connecting');
    try {
      const serverInfo = await backend.serverInfo();
      setInfo(serverInfo);
      await backend.startEvents();
      await Promise.all([refreshTasks(), refreshUnits()]);
      setConnected(true);
      setView('tasks');
    } catch (caught) {
      setConnected(false);
      setEventsStatus('error');
      setError(errorMessage(caught));
      setView('settings');
      void backend.stopEvents().catch(() => {});
    } finally {
      setBusy(false);
    }
  }, [refreshTasks, refreshUnits]);

  useEffect(() => {
    if (!tauri) return;
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];

    const init = async (): Promise<void> => {
      unlisteners.push(
        await listen<ServerEvent>('taskify-event', (event) => {
          const payload = event.payload;
          void refreshTasks();
          if (selectedRef.current && payload.taskId === selectedRef.current) {
            void loadLogs(selectedRef.current);
          }
          if (payload.type === 'server.reset') {
            void refreshUnits();
          }
        }),
      );
      unlisteners.push(
        await listen<EventsStatus>('taskify-events-status', (event) => {
          setEventsStatus(event.payload.status);
          if (event.payload.status === 'connected') {
            void refreshTasks();
          }
        }),
      );

      const loaded = await backend.getConfig();
      if (disposed) return;
      setConfig(loaded);
      if (loaded.serverUrl && loaded.hasToken) {
        await connect();
      } else {
        setView('settings');
      }
    };

    void init().catch((caught) => {
      if (disposed) return;
      setError(errorMessage(caught));
      setConfig(EMPTY_CONFIG);
      setView('settings');
    });

    return () => {
      disposed = true;
      for (const unlisten of unlisteners) unlisten();
      void backend.stopEvents().catch(() => {});
    };
  }, [connect, loadLogs, refreshTasks, refreshUnits, tauri]);

  useEffect(() => {
    if (!connected) return;
    const timer = window.setInterval(() => {
      void refreshTasks();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [connected, refreshTasks]);

  useEffect(() => {
    if (!connected) return;
    const timer = window.setInterval(() => {
      void refreshUnits();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [connected, refreshUnits]);

  useEffect(() => {
    setSelectedTask(tasks.find((task) => task.id === selectedId) ?? null);
  }, [tasks, selectedId]);

  useEffect(() => {
    if (!selectedId) {
      setLogs('');
      return;
    }
    void loadLogs(selectedId);
  }, [loadLogs, selectedId]);

  useEffect(() => {
    if (!follow || !selectedId) return;
    const timer = window.setInterval(() => {
      void loadLogs(selectedId);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [follow, loadLogs, selectedId]);

  useEffect(() => {
    if (follow && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [follow, logs]);

  useEffect(() => {
    if (view === 'units' && !selectedUnitKey && units[0]) {
      setSelectedUnitKey(units[0].key);
    }
  }, [selectedUnitKey, units, view]);

  useEffect(() => {
    if (!selectedUnitKey) {
      setSelectedUnit(null);
      return;
    }
    let cancelled = false;
    void backend
      .getUnit(selectedUnitKey)
      .then((detail) => {
        if (!cancelled) setSelectedUnit(detail);
      })
      .catch((caught) => {
        if (!cancelled) setError(errorMessage(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [selectedUnitKey]);

  const visibleTasks = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return tasks;
    return tasks.filter(
      (task) =>
        task.id.includes(needle) ||
        task.name.toLowerCase().includes(needle) ||
        task.cwd.toLowerCase().includes(needle) ||
        commandText(task.command).toLowerCase().includes(needle),
    );
  }, [query, tasks]);

  const runAction = async (label: string, action: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await refreshTasks();
      if (selectedId) await loadLogs(selectedId);
    } catch (caught) {
      setError(`${label}: ${errorMessage(caught)}`);
    } finally {
      setBusy(false);
    }
  };

  const ackSelected = async (): Promise<void> => {
    if (!selectedTask) return;
    if (!window.confirm(`Acknowledge task ${selectedTask.id}? This deletes its record and logs.`)) return;
    const id = selectedTask.id;
    setBusy(true);
    setError(null);
    try {
      await backend.ackTask(id);
      setSelectedId(null);
      await refreshTasks();
    } catch (caught) {
      setError(`ack: ${errorMessage(caught)}`);
    } finally {
      setBusy(false);
    }
  };

  const removeSelected = async (): Promise<void> => {
    if (!selectedTask) return;
    if (!window.confirm(`Force remove task ${selectedTask.id} and its logs?`)) return;
    const id = selectedTask.id;
    setBusy(true);
    setError(null);
    try {
      await backend.removeTask(id);
      setSelectedId(null);
      await refreshTasks();
    } catch (caught) {
      setError(`remove: ${errorMessage(caught)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleCreated = async (task: Task, attach: boolean): Promise<void> => {
    setShowCreate(false);
    setCreateUnit(null);
    setSelectedId(task.id);
    setView('tasks');
    await refreshTasks();
    if (attach) setTerminalTask(task);
  };

  const handleConfigSaved = (saved: ConfigView): void => {
    setConfig(saved);
    void connect();
  };

  const handleCleared = (): void => {
    setConfig(EMPTY_CONFIG);
    setConnected(false);
    setInfo(null);
    setTasks([]);
    setUnits([]);
    setSelectedId(null);
    setSelectedUnitKey(null);
    setSelectedUnit(null);
    setTerminalTask(null);
    setEventsStatus('offline');
    setView('settings');
  };

  if (!tauri) {
    return (
      <div className="boot-screen">
        <div>
          <h1>Taskify Desktop</h1>
          <p>This UI must run inside the Tauri shell.</p>
          <code>cd desktop && npm run tauri dev</code>
        </div>
      </div>
    );
  }

  if (!config) {
    return (
      <div className="boot-screen">
        <div>
          <h1>Taskify</h1>
          <p>Loading desktop configuration…</p>
        </div>
      </div>
    );
  }

  const connectionLabel = connected
    ? eventsStatus === 'connected'
      ? 'events live'
      : eventsStatus
    : 'disconnected';

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">T</div>
          <div>
            <strong>Taskify</strong>
            <span>remote tasks</span>
          </div>
        </div>

        <nav className="nav">
          <button
            type="button"
            className={view === 'tasks' ? 'nav-item active' : 'nav-item'}
            onClick={() => setView('tasks')}
          >
            <span>Tasks</span>
            <span className="count">{tasks.length}</span>
          </button>
          <button
            type="button"
            className={view === 'units' ? 'nav-item active' : 'nav-item'}
            onClick={() => setView('units')}
          >
            <span>Units</span>
            <span className="count">{units.length}</span>
          </button>
          <button
            type="button"
            className={view === 'settings' ? 'nav-item active' : 'nav-item'}
            onClick={() => setView('settings')}
          >
            <span>Settings</span>
          </button>
        </nav>

        <div className="sidebar-foot">
          <div className={`connection ${connected ? 'connection-online' : ''}`}>
            <span className="dot" />
            <span>{connectionLabel}</span>
          </div>
          <div className="server-url">{config.serverUrl ?? 'not configured'}</div>
          <div className="version">v0.1.0</div>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div>
            <h1>{view === 'tasks' ? 'Tasks' : view === 'units' ? 'Units' : 'Settings'}</h1>
            <p>
              {view === 'tasks'
                ? 'Long-running processes on the remote daemon.'
                : view === 'units'
                  ? 'Server-side task templates.'
                  : 'Connection and token storage.'}
            </p>
          </div>
          <div className="topbar-actions">
            <button type="button" className="button" onClick={() => void refreshTasks()} disabled={!connected}>
              Refresh
            </button>
            <button
              type="button"
              className="button button-primary"
              onClick={() => {
                setCreateUnit(null);
                setShowCreate(true);
              }}
              disabled={!connected}
            >
              New task
            </button>
          </div>
        </header>

        {error && (
          <div className="error-banner">
            <span>{error}</span>
            <button type="button" className="button button-ghost" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        )}

        {view === 'settings' && (
          <Settings
            config={config}
            info={info}
            onSaved={handleConfigSaved}
            onCleared={handleCleared}
          />
        )}

        {view === 'tasks' && (
          <div className="tasks-layout">
            <section className="task-list-panel">
              <div className="toolbar">
                <input
                  className="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Filter by id, name, cwd or command"
                />
                <span className="muted">{visibleTasks.length} tasks</span>
              </div>
              <div className="task-list">
                {visibleTasks.length === 0 && (
                  <div className="empty">
                    <strong>No tasks</strong>
                    <span>{connected ? 'Create one to get started.' : 'Connect to the daemon first.'}</span>
                  </div>
                )}
                {visibleTasks.map((task) => (
                  <button
                    type="button"
                    key={task.id}
                    className={task.id === selectedId ? 'task-row selected' : 'task-row'}
                    onClick={() => setSelectedId(task.id)}
                  >
                    <span className="task-id">#{task.id}</span>
                    <span className="task-copy">
                      <strong>{task.name}</strong>
                      <span>{truncate(commandText(task.command), 90)}</span>
                    </span>
                    <span className={statusClass(task.status)}>{statusLabel(task.status)}</span>
                    <span className="task-time">{formatRelative(task.updatedAt)}</span>
                  </button>
                ))}
              </div>
            </section>

            <section className="detail-panel">
              {!selectedTask ? (
                <div className="empty detail-empty">
                  <strong>Select a task</strong>
                  <span>Logs and controls appear here.</span>
                </div>
              ) : (
                <>
                  <div className="detail-head">
                    <div>
                      <div className="detail-kicker">#{selectedTask.id}</div>
                      <h2>{selectedTask.name}</h2>
                      <div className="detail-sub">
                        <span className={statusClass(selectedTask.status)}>{statusLabel(selectedTask.status)}</span>
                        {selectedTask.state && <span className="state">{selectedTask.state}</span>}
                        <span className="muted">{formatRelative(selectedTask.updatedAt)}</span>
                      </div>
                    </div>
                    <div className="detail-actions">
                      {selectedTask.status === 'running' && (
                        <>
                          <button type="button" className="button button-primary" onClick={() => setTerminalTask(selectedTask)}>
                            Attach
                          </button>
                          <button
                            type="button"
                            className="button"
                            onClick={() => void runAction('stop', () => backend.stopTask(selectedTask.id))}
                            disabled={busy}
                          >
                            Stop
                          </button>
                          <button
                            type="button"
                            className="button button-danger"
                            onClick={() => void runAction('kill', () => backend.killTask(selectedTask.id))}
                            disabled={busy}
                          >
                            Kill
                          </button>
                        </>
                      )}
                      {isTerminalStatus(selectedTask.status) && (
                        <button type="button" className="button" onClick={() => void ackSelected()} disabled={busy}>
                          Ack
                        </button>
                      )}
                      <button type="button" className="button button-danger" onClick={() => void removeSelected()} disabled={busy}>
                        Remove
                      </button>
                    </div>
                  </div>

                  {selectedTask.message && <div className="task-message">{selectedTask.message}</div>}
                  {selectedTask.progress !== null && (
                    <div className="progress">
                      <span style={{ width: `${Math.max(0, Math.min(100, selectedTask.progress))}%` }} />
                    </div>
                  )}

                  <div className="meta-grid">
                    <div><span>Mode</span><strong>{selectedTask.mode}</strong></div>
                    <div><span>PID</span><strong>{selectedTask.pid ?? '-'}</strong></div>
                    <div><span>Exit</span><strong>{selectedTask.exitCode ?? '-'}</strong></div>
                    <div><span>Signal</span><strong>{selectedTask.signal ?? '-'}</strong></div>
                    <div><span>Timeout</span><strong>{formatDuration(selectedTask.timeoutMs)}</strong></div>
                    <div><span>Started</span><strong>{formatDate(selectedTask.startedAt)}</strong></div>
                    <div><span>Ended</span><strong>{formatDate(selectedTask.endedAt)}</strong></div>
                    <div><span>Created</span><strong>{formatDate(selectedTask.createdAt)}</strong></div>
                  </div>

                  <div className="command-block">
                    <span>Command</span>
                    <code>{commandText(selectedTask.command)}</code>
                    <span>cwd</span>
                    <code>{selectedTask.cwd}</code>
                  </div>

                  <div className="logs-head">
                    <strong>Logs</strong>
                    <div>
                      <button
                        type="button"
                        className={follow ? 'button button-small active' : 'button button-small'}
                        onClick={() => setFollow((value) => !value)}
                      >
                        Follow
                      </button>
                      <button
                        type="button"
                        className="button button-small"
                        onClick={() => void loadLogs(selectedTask.id)}
                      >
                        Reload
                      </button>
                    </div>
                  </div>
                  <pre className="logs" ref={logRef}>
                    {logs || 'No output yet.'}
                  </pre>
                </>
              )}
            </section>
          </div>
        )}

        {view === 'units' && (
          <div className="tasks-layout">
            <section className="task-list-panel">
              <div className="toolbar">
                <span className="muted">{units.length} server units</span>
                <button type="button" className="button button-small" onClick={() => void refreshUnits()}>
                  Refresh
                </button>
              </div>
              <div className="task-list">
                {units.length === 0 && (
                  <div className="empty">
                    <strong>No units</strong>
                    <span>Add a unit under ~/.taskify/units on the daemon host.</span>
                  </div>
                )}
                {units.map((unit) => (
                  <button
                    type="button"
                    key={unit.key}
                    className={unit.key === selectedUnitKey ? 'task-row selected' : 'task-row'}
                    onClick={() => setSelectedUnitKey(unit.key)}
                  >
                    <span className="task-id unit-key">{unit.key}</span>
                    <span className="task-copy">
                      <strong>{unit.name}</strong>
                      <span>{unit.description ?? unit.source}</span>
                    </span>
                    <span className="unit-timeout">{timeoutLabel(unit.timeout)}</span>
                  </button>
                ))}
              </div>
            </section>
            <section className="detail-panel">
              {!selectedUnit ? (
                <div className="empty detail-empty">
                  <strong>Select a unit</strong>
                  <span>Inspect its command and run it.</span>
                </div>
              ) : (
                <>
                  <div className="detail-head">
                    <div>
                      <div className="detail-kicker">{selectedUnit.key}</div>
                      <h2>{selectedUnit.name}</h2>
                      <div className="detail-sub">
                        <span className="muted">{selectedUnit.description ?? 'No description'}</span>
                      </div>
                    </div>
                    <div className="detail-actions">
                      <button
                        type="button"
                        className="button button-primary"
                        onClick={() => {
                          setCreateUnit(selectedUnit.key);
                          setShowCreate(true);
                        }}
                      >
                        Run unit
                      </button>
                    </div>
                  </div>

                  <div className="meta-grid">
                    <div><span>Timeout</span><strong>{formatDuration(selectedUnit.timeoutMs)}</strong></div>
                    <div><span>Shell</span><strong>{String(selectedUnit.shell)}</strong></div>
                    <div><span>Source</span><strong>{selectedUnit.source}</strong></div>
                  </div>

                  <div className="command-block">
                    <span>Command</span>
                    <code>{commandText(selectedUnit.command)}</code>
                    <span>cwd</span>
                    <code>{selectedUnit.cwd}</code>
                  </div>

                  <div className="logs-head"><strong>Raw definition</strong></div>
                  <pre className="logs">
                    {JSON.stringify(selectedUnit.manifest, null, 2)}
                  </pre>
                </>
              )}
            </section>
          </div>
        )}
      </main>

      {showCreate && (
        <CreateTaskModal
          units={units}
          initialUnit={createUnit}
          onClose={() => {
            setShowCreate(false);
            setCreateUnit(null);
          }}
          onCreated={(task, attach) => void handleCreated(task, attach)}
        />
      )}

      {terminalTask && (
        <TerminalPanel
          taskId={terminalTask.id}
          taskName={terminalTask.name}
          readOnly={false}
          onClose={() => setTerminalTask(null)}
        />
      )}
    </div>
  );
}
