import { useCallback, useEffect, useRef, useState } from 'react';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { backend, errorMessage, isTauriRuntime } from './api';
import { ConfirmDialog } from './components/ConfirmDialog';
import { CreateTaskModal } from './components/CreateTaskModal';
import { Icon, type IconName } from './components/Icon';
import { OutputPanel } from './components/OutputPanel';
import { SettingsModal } from './components/SettingsModal';
import { TerminalPanel } from './components/TerminalPanel';
import type {
  ConfigView,
  EventsStatus,
  NotificationSettings,
  ServerEvent,
  Task,
  TaskStatus,
  UnitSummary,
} from './types';
import { formatRelative, statusText, truncate } from './utils';

interface ConfirmState {
  title: string;
  message: string;
  confirmLabel: string;
  action: () => Promise<void> | void;
}

const EMPTY_CONFIG: ConfigView = { serverUrl: null, hasToken: false };
const NOTIFY_KEY = 'taskify.notify.settings.v1';
const SUBSCRIBE_KEY = 'taskify.notify.tasks.v1';
const STATUS_VALUES: TaskStatus[] = ['running', 'exited', 'failed', 'killed', 'lost'];

function defaultNotifications(): NotificationSettings {
  return {
    enabled: false,
    scope: 'subscribed',
    statuses: ['exited', 'failed', 'killed', 'lost'],
  };
}

function loadNotifications(): NotificationSettings {
  try {
    const raw = localStorage.getItem(NOTIFY_KEY);
    if (!raw) return defaultNotifications();
    const parsed = JSON.parse(raw) as Partial<NotificationSettings>;
    const statuses = Array.isArray(parsed.statuses)
      ? parsed.statuses.filter((value): value is TaskStatus => STATUS_VALUES.includes(value as TaskStatus))
      : defaultNotifications().statuses;
    return {
      enabled: parsed.enabled === true,
      scope: parsed.scope === 'all' ? 'all' : 'subscribed',
      statuses,
    };
  } catch {
    return defaultNotifications();
  }
}

function loadSubscriptions(): Set<string> {
  try {
    const raw = localStorage.getItem(SUBSCRIBE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : []);
  } catch {
    return new Set();
  }
}

function statusIconName(status: TaskStatus): IconName {
  switch (status) {
    case 'running':
      return 'loader';
    case 'exited':
      return 'check';
    case 'failed':
      return 'close';
    case 'killed':
      return 'minus';
    case 'lost':
      return 'alert';
    default:
      return 'alert';
  }
}

export default function App() {
  const tauri = isTauriRuntime();
  const [config, setConfig] = useState<ConfigView | null>(null);
  const [connected, setConnected] = useState(false);
  const [eventsStatus, setEventsStatus] = useState<string>('offline');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [units, setUnits] = useState<UnitSummary[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [terminalTask, setTerminalTask] = useState<Task | null>(null);
  const [outputTask, setOutputTask] = useState<Task | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [notifications, setNotifications] = useState<NotificationSettings>(loadNotifications);
  const [subscribed, setSubscribed] = useState<Set<string>>(loadSubscriptions);

  const notificationsRef = useRef(notifications);
  const subscribedRef = useRef(subscribed);
  const tasksRef = useRef<Map<string, Task>>(new Map());
  const baselineSeqRef = useRef(0);
  const maxSeqRef = useRef(0);

  useEffect(() => {
    notificationsRef.current = notifications;
    localStorage.setItem(NOTIFY_KEY, JSON.stringify(notifications));
  }, [notifications]);

  useEffect(() => {
    subscribedRef.current = subscribed;
    localStorage.setItem(SUBSCRIBE_KEY, JSON.stringify([...subscribed]));
  }, [subscribed]);

  useEffect(() => {
    tasksRef.current = new Map(tasks.map((task) => [task.id, task]));
  }, [tasks]);

  const refreshTasks = useCallback(async (): Promise<void> => {
    try {
      const list = await backend.listTasks();
      list.sort((a, b) => {
        const running = Number(a.status !== 'running') - Number(b.status !== 'running');
        if (running !== 0) return running;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
      setTasks(list);
      tasksRef.current = new Map(list.map((task) => [task.id, task]));
      setSubscribed((previous) => {
        const next = new Set([...previous].filter((id) => list.some((task) => task.id === id)));
        return next.size === previous.size ? previous : next;
      });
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

  const connect = useCallback(async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setEventsStatus('connecting');
    try {
      const info = await backend.serverInfo();
      baselineSeqRef.current = info.eventSeq;
      maxSeqRef.current = Math.max(maxSeqRef.current, info.eventSeq);
      await Promise.all([refreshTasks(), refreshUnits()]);
      await backend.startEvents();
      setConnected(true);
      setSettingsOpen(false);
    } catch (caught) {
      setConnected(false);
      setEventsStatus('error');
      setError(errorMessage(caught));
      setSettingsOpen(true);
      void backend.stopEvents().catch(() => {});
    } finally {
      setBusy(false);
    }
  }, [refreshTasks, refreshUnits]);

  const openSettings = useCallback((): void => {
    setError(null);
    setSettingsOpen(true);
  }, []);

  useEffect(() => {
    if (!tauri) return;
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];

    const notifyForEvent = (payload: ServerEvent): void => {
      if (payload.seq <= baselineSeqRef.current) return;
      const prefs = notificationsRef.current;
      if (!prefs.enabled) return;

      let status: TaskStatus | null = null;
      if (payload.type === 'task.started') {
        status = 'running';
      } else if (payload.type === 'task.exited') {
        const candidate = payload.data.status;
        if (typeof candidate === 'string' && STATUS_VALUES.includes(candidate as TaskStatus)) {
          status = candidate as TaskStatus;
        }
      }
      if (!status || !prefs.statuses.includes(status)) return;

      const taskId = payload.taskId;
      if (!taskId) return;
      if (prefs.scope === 'subscribed' && !subscribedRef.current.has(taskId)) return;

      const eventTask = payload.data.task as { name?: unknown } | undefined;
      const taskName =
        (typeof eventTask?.name === 'string' ? eventTask.name : undefined) ??
        tasksRef.current.get(taskId)?.name ??
        `任务 ${taskId}`;
      const exitCode = payload.data.exitCode;
      const suffix = typeof exitCode === 'number' ? ` · exit ${exitCode}` : '';
      void backend.notify('Taskify', `${taskName} · ${statusText(status)}${suffix}`).catch(() => {});
    };

    const init = async (): Promise<void> => {
      unlisteners.push(
        await listen<ServerEvent>('taskify-event', (event) => {
          const payload = event.payload;
          if (typeof payload.seq === 'number') {
            maxSeqRef.current = Math.max(maxSeqRef.current, payload.seq);
            if (payload.seq > baselineSeqRef.current) {
              notifyForEvent(payload);
              baselineSeqRef.current = payload.seq;
            }
          }
          void refreshTasks();
        }),
      );
      unlisteners.push(
        await listen<EventsStatus>('taskify-events-status', (event) => {
          setEventsStatus(event.payload.status);
          if (event.payload.status === 'connected') void refreshTasks();
        }),
      );
      unlisteners.push(
        await listen<string>('taskify-error', (event) => {
          setError(event.payload);
        }),
      );
      unlisteners.push(
        await listen<string>('taskify-open-view', (event) => {
          if (event.payload === 'settings') {
            setError(null);
            setSettingsOpen(true);
          } else {
            setSettingsOpen(false);
          }
        }),
      );

      const loaded = await backend.getConfig();
      if (disposed) return;
      setConfig(loaded);
      if (loaded.serverUrl && loaded.hasToken) {
        await connect();
      } else {
        setSettingsOpen(true);
      }
    };

    void init().catch((caught) => {
      if (disposed) return;
      setError(errorMessage(caught));
      setConfig(EMPTY_CONFIG);
      setSettingsOpen(true);
    });

    return () => {
      disposed = true;
      for (const unlisten of unlisteners) unlisten();
      void backend.stopEvents().catch(() => {});
    };
  }, [connect, refreshTasks, tauri]);

  useEffect(() => {
    if (!connected) return;
    const timer = window.setInterval(() => {
      void refreshTasks();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [connected, refreshTasks]);

  const updateNotifications = (next: NotificationSettings): void => {
    if (next.enabled && !notificationsRef.current.enabled) {
      baselineSeqRef.current = maxSeqRef.current;
    }
    setNotifications(next);
  };

  const toggleSubscription = (id: string): void => {
    setSubscribed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const runAction = async (label: string, action: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await refreshTasks();
    } catch (caught) {
      setError(`${label}: ${errorMessage(caught)}`);
    } finally {
      setBusy(false);
    }
  };

  const requestConfirm = (state: ConfirmState): void => setConfirm(state);

  const confirmAck = (task: Task): void => {
    requestConfirm({
      title: '签收任务',
      message: `签收「${task.name}」？任务记录和日志会被删除。`,
      confirmLabel: '签收',
      action: async () => {
        await backend.ackTask(task.id);
        await refreshTasks();
      },
    });
  };

  const runConfirm = async (): Promise<void> => {
    if (!confirm) return;
    setBusy(true);
    setError(null);
    try {
      await confirm.action();
      setConfirm(null);
    } catch (caught) {
      setError(errorMessage(caught));
      setConfirm(null);
    } finally {
      setBusy(false);
    }
  };

  const handleCreated = async (task: Task, attach: boolean): Promise<void> => {
    setShowCreate(false);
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
    setTasks([]);
    setUnits([]);
    setTerminalTask(null);
    setOutputTask(null);
    setEventsStatus('offline');
    openSettings();
  };

  const requestClear = (): void => {
    requestConfirm({
      title: '清空配置',
      message: '会删除服务器地址和 Windows Credential Manager 里的 token，并停止事件订阅。',
      confirmLabel: '清空',
      action: async () => {
        await backend.clearConfig();
        handleCleared();
      },
    });
  };

  const testNotification = (): void => {
    void backend.notify('Taskify', '测试通知').catch((caught) => setError(errorMessage(caught)));
  };

  if (!tauri) {
    return (
      <div className="boot-screen">
        <span className="boot-mark">
          <Icon name="logo" size={30} />
        </span>
        <h1>Taskify</h1>
        <p>请通过 Tauri 启动客户端。</p>
      </div>
    );
  }

  if (!config) {
    return (
      <div className="boot-screen">
        <span className="boot-mark">
          <Icon name="logo" size={30} />
        </span>
        <h1>Taskify</h1>
        <p>正在载入…</p>
      </div>
    );
  }

  const connectionText = connected
    ? eventsStatus === 'connected'
      ? '已连接'
      : eventsStatus === 'connecting'
        ? '连接中'
        : '事件断开'
    : '未连接';

  const modalOpen =
    settingsOpen || showCreate || terminalTask !== null || outputTask !== null || confirm !== null;

  return (
    <div className="app">
      <div className="app-main" aria-hidden={modalOpen || undefined}>
        <header className="window-header">
          <div className="brand">
            <span className="brand-mark">
              <Icon name="logo" size={20} />
            </span>
            <span className="brand-name">Taskify</span>
          </div>

          <div className={`connection${connected ? ' online' : ''}`} aria-live="polite">
            <span className="dot" />
            <span>{connectionText}</span>
          </div>

          <div className="header-actions">
            <button
              type="button"
              className="icon-button"
              onClick={openSettings}
              aria-label="打开设置"
              title="设置"
              aria-haspopup="dialog"
            >
              <Icon name="settings" size={18} />
            </button>
            <button
              type="button"
              className="button button-primary"
              onClick={() => setShowCreate(true)}
              disabled={!connected}
            >
              <Icon name="plus" size={16} />
              <span>新建任务</span>
            </button>
          </div>
        </header>

        {error && (
          <div className="error-banner" role="alert">
            <Icon name="alert" size={16} />
            <span className="error-text">{error}</span>
            <button
              type="button"
              className="icon-button"
              onClick={() => setError(null)}
              aria-label="关闭错误提示"
              title="关闭"
            >
              <Icon name="close" size={16} />
            </button>
          </div>
        )}

        <main className="task-page">
          <div className="list-head">
            <h1>任务</h1>
            <span className="list-count">{tasks.length}</span>
          </div>

          <div className="task-list">
            {tasks.length === 0 && (
              <div className="empty">
                <Icon name="logo" size={28} />
                <strong>没有任务</strong>
                <span>{connected ? '点击「新建任务」开始。' : '点击右上角设置连接服务器。'}</span>
              </div>
            )}

            {tasks.map((task) => (
              <div className="task-row" key={task.id}>
                <span className={`task-status-icon status-${task.status}`} title={statusText(task.status)}>
                  <Icon name={statusIconName(task.status)} size={16} />
                </span>

                <div className="task-main">
                  <span className="task-name">{truncate(task.name, 90)}</span>
                  <span className="task-meta">
                    #{task.id} · {formatRelative(task.updatedAt)}
                  </span>
                </div>

                <span className={`status-pill status-${task.status}`}>{statusText(task.status)}</span>

                <div className="task-actions">
                  <button
                    type="button"
                    className={subscribed.has(task.id) ? 'icon-button bell active' : 'icon-button bell'}
                    title={subscribed.has(task.id) ? '取消订阅通知' : '订阅任务通知'}
                    aria-label={subscribed.has(task.id) ? '取消订阅通知' : '订阅任务通知'}
                    aria-pressed={subscribed.has(task.id)}
                    onClick={() => toggleSubscription(task.id)}
                  >
                    <Icon name={subscribed.has(task.id) ? 'bellFilled' : 'bell'} size={16} />
                  </button>

                  {task.status === 'running' && (
                    <>
                      <button
                        type="button"
                        className="icon-button"
                        title="打开终端"
                        aria-label="打开终端"
                        onClick={() => setTerminalTask(task)}
                      >
                        <Icon name="terminal" size={16} />
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        title="停止任务"
                        aria-label="停止任务"
                        onClick={() => void runAction('停止', () => backend.stopTask(task.id))}
                        disabled={busy}
                      >
                        <Icon name="stop" size={16} />
                      </button>
                    </>
                  )}

                  {task.status !== 'running' && (
                    <>
                      <button
                        type="button"
                        className="icon-button"
                        title="查看输出"
                        aria-label="查看输出"
                        onClick={() => setOutputTask(task)}
                      >
                        <Icon name="fileText" size={16} />
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        title="签收任务"
                        aria-label="签收任务"
                        onClick={() => confirmAck(task)}
                        disabled={busy}
                      >
                        <Icon name="check" size={16} />
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </main>
      </div>

      {settingsOpen && (
        <SettingsModal
          config={config}
          notifications={notifications}
          connectionError={error}
          onClose={() => setSettingsOpen(false)}
          onSaved={handleConfigSaved}
          onRequestClear={requestClear}
          onNotificationsChange={updateNotifications}
          onTestNotification={testNotification}
        />
      )}

      {showCreate && (
        <CreateTaskModal
          units={units}
          initialUnit={null}
          onClose={() => setShowCreate(false)}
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

      {outputTask && <OutputPanel task={outputTask} onClose={() => setOutputTask(null)} />}

      {confirm && (
        <ConfirmDialog
          title={confirm.title}
          message={confirm.message}
          confirmLabel={confirm.confirmLabel}
          busy={busy}
          onConfirm={() => void runConfirm()}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  );
}
