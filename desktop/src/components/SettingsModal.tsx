import { useEffect, useId, useState } from 'react';
import { backend, errorMessage } from '../api';
import type { ConfigView, NotificationScope, NotificationSettings, TaskStatus } from '../types';
import { Icon } from './Icon';
import { Modal } from './Modal';

const STATUS_OPTIONS: Array<{ value: TaskStatus; label: string }> = [
  { value: 'running', label: '开始运行' },
  { value: 'exited', label: '已完成' },
  { value: 'failed', label: '失败' },
  { value: 'killed', label: '被终止' },
  { value: 'lost', label: '丢失' },
];

interface SettingsModalProps {
  config: ConfigView | null;
  notifications: NotificationSettings;
  connectionError: string | null;
  onClose: () => void;
  onSaved: (config: ConfigView) => void;
  onRequestClear: () => void;
  onNotificationsChange: (settings: NotificationSettings) => void;
  onTestNotification: () => void;
}

export function SettingsModal({
  config,
  notifications,
  connectionError,
  onClose,
  onSaved,
  onRequestClear,
  onNotificationsChange,
  onTestNotification,
}: SettingsModalProps) {
  const [serverUrl, setServerUrl] = useState(config?.serverUrl ?? '');
  const [token, setToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();

  useEffect(() => {
    if (config?.serverUrl) setServerUrl(config.serverUrl);
  }, [config?.serverUrl]);

  const save = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      const saved = await backend.saveConfig(serverUrl, token.trim() ? token : null);
      setToken('');
      onSaved(saved);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  const toggleStatus = (status: TaskStatus, checked: boolean): void => {
    const statuses = checked
      ? [...notifications.statuses, status]
      : notifications.statuses.filter((value) => value !== status);
    onNotificationsChange({ ...notifications, statuses });
  };

  const setScope = (scope: NotificationScope): void => {
    onNotificationsChange({ ...notifications, scope });
  };

  const shownError = error ?? connectionError;

  return (
    <Modal onClose={onClose} labelledBy={titleId} className="settings-modal">
      <header className="modal-header">
        <div className="modal-heading">
          <h2 id={titleId}>设置</h2>
          <p>连接与任务通知</p>
        </div>
        <button
          type="button"
          className="icon-button modal-close"
          onClick={onClose}
          aria-label="关闭设置"
          title="关闭设置"
        >
          <Icon name="close" size={18} />
        </button>
      </header>

      <div className="modal-body">
        <section className="settings-section">
          <div className="settings-section-head">
            <h3>服务器</h3>
            <p>地址与访问 token。</p>
          </div>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label className="field">
              <span>服务器地址</span>
              <input
                data-autofocus
                value={serverUrl}
                onChange={(event) => setServerUrl(event.target.value)}
                placeholder="http://100.x.x.x:7420"
                spellCheck={false}
                autoComplete="off"
              />
            </label>

            <label className="field">
              <span>Token</span>
              <input
                type="password"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder={config?.hasToken ? '已保存，留空保持不变' : '粘贴 token'}
                spellCheck={false}
                autoComplete="off"
              />
              <small>只保存在 Windows Credential Manager，不会回传到页面。</small>
            </label>

            {shownError && (
              <div className="inline-error" role="alert">
                <Icon name="alert" size={14} />
                <span>{shownError}</span>
              </div>
            )}

            <div className="button-row">
              <button type="submit" className="button button-primary" disabled={saving}>
                {saving ? '保存中…' : '保存并连接'}
              </button>
              <button type="button" className="button button-ghost" onClick={onRequestClear}>
                清空配置
              </button>
            </div>
          </form>
        </section>

        <div className="section-divider" />

        <section className="settings-section">
          <div className="settings-toggle-row">
            <div className="settings-section-head">
              <h3>任务通知</h3>
              <p>状态变化时发送静音系统通知。</p>
            </div>
            <label className="switch">
              <input
                type="checkbox"
                role="switch"
                aria-label="任务通知"
                checked={notifications.enabled}
                onChange={(event) =>
                  onNotificationsChange({ ...notifications, enabled: event.target.checked })
                }
              />
              <span className="switch-track" />
            </label>
          </div>

          <fieldset className="notification-controls" disabled={!notifications.enabled}>
            <legend className="sr-only">任务通知选项</legend>

            <div className="field" role="radiogroup" aria-labelledby="notify-scope-label">
              <span id="notify-scope-label">通知范围</span>
              <div className="choice-row">
                <label className="choice">
                  <input
                    type="radio"
                    name="notify-scope"
                    checked={notifications.scope === 'subscribed'}
                    onChange={() => setScope('subscribed')}
                  />
                  <span className="control control-radio" aria-hidden="true" />
                  <span>仅订阅的任务</span>
                </label>
                <label className="choice">
                  <input
                    type="radio"
                    name="notify-scope"
                    checked={notifications.scope === 'all'}
                    onChange={() => setScope('all')}
                  />
                  <span className="control control-radio" aria-hidden="true" />
                  <span>所有任务</span>
                </label>
              </div>
              <small>在任务列表点铃铛可以订阅单个任务。</small>
            </div>

            <div className="field" role="group" aria-labelledby="notify-status-label">
              <span id="notify-status-label">触发状态</span>
              <div className="status-options">
                {STATUS_OPTIONS.map((option) => (
                  <label key={option.value} className="choice">
                    <input
                      type="checkbox"
                      checked={notifications.statuses.includes(option.value)}
                      onChange={(event) => toggleStatus(option.value, event.target.checked)}
                    />
                    <span className="control" aria-hidden="true">
                      <Icon name="check" size={12} strokeWidth={2.4} />
                    </span>
                    <span>{option.label}</span>
                  </label>
                ))}
              </div>
            </div>
          </fieldset>

          <button type="button" className="button notification-test" onClick={onTestNotification}>
            <Icon name="bell" size={16} />
            <span>发送测试通知</span>
          </button>
        </section>
      </div>
    </Modal>
  );
}
