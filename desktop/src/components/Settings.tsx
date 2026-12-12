import { useEffect, useState } from 'react';
import { backend, errorMessage } from '../api';
import type { ConfigView, NotificationSettings, NotificationScope, TaskStatus } from '../types';

const STATUS_OPTIONS: Array<{ value: TaskStatus; label: string }> = [
  { value: 'running', label: '开始运行' },
  { value: 'exited', label: '已完成' },
  { value: 'failed', label: '失败' },
  { value: 'killed', label: '被终止' },
  { value: 'lost', label: '丢失' },
];

interface SettingsProps {
  config: ConfigView | null;
  notifications: NotificationSettings;
  onSaved: (config: ConfigView) => void;
  onRequestClear: () => void;
  onNotificationsChange: (settings: NotificationSettings) => void;
  onTestNotification: () => void;
  onBack: () => void;
}

export function Settings({
  config,
  notifications,
  onSaved,
  onRequestClear,
  onNotificationsChange,
  onTestNotification,
  onBack,
}: SettingsProps) {
  const [serverUrl, setServerUrl] = useState(config?.serverUrl ?? '');
  const [token, setToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  return (
    <div className="settings-view">
      <div className="section-head">
        <div>
          <h2>设置</h2>
          <p>连接信息和任务通知</p>
        </div>
        <button type="button" className="button" onClick={onBack}>
          返回
        </button>
      </div>

      <section className="panel">
        <h3>连接</h3>
        <label className="field">
          <span>服务器地址</span>
          <input
            value={serverUrl}
            onChange={(event) => setServerUrl(event.target.value)}
            placeholder="http://100.x.x.x:7420"
            spellCheck={false}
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
          />
          <small>只保存在 Windows Credential Manager，不会回传到页面。</small>
        </label>
        {error && <div className="inline-error">{error}</div>}
        <div className="button-row">
          <button type="button" className="button button-primary" onClick={() => void save()} disabled={saving}>
            {saving ? '保存中…' : '保存并连接'}
          </button>
          <button type="button" className="button" onClick={onRequestClear}>
            清空配置
          </button>
        </div>
      </section>

      <section className="panel">
        <div className="panel-title">
          <div>
            <h3>任务通知</h3>
            <p>订阅状态变化后直接发系统通知，静音，不弹应用内提示。</p>
          </div>
          <label className="switch">
            <input
              type="checkbox"
              checked={notifications.enabled}
              onChange={(event) =>
                onNotificationsChange({ ...notifications, enabled: event.target.checked })
              }
            />
            <span />
          </label>
        </div>

        <div className={notifications.enabled ? 'notification-body' : 'notification-body disabled'}>
          <div className="field">
            <span>通知范围</span>
            <div className="choice-row">
              <label className="choice">
                <input
                  type="radio"
                  checked={notifications.scope === 'subscribed'}
                  onChange={() => setScope('subscribed')}
                />
                <span>仅订阅的任务</span>
              </label>
              <label className="choice">
                <input
                  type="radio"
                  checked={notifications.scope === 'all'}
                  onChange={() => setScope('all')}
                />
                <span>所有任务</span>
              </label>
            </div>
            <small>在任务列表点铃铛可以订阅单个任务。</small>
          </div>

          <div className="field">
            <span>触发状态</span>
            <div className="status-options">
              {STATUS_OPTIONS.map((option) => (
                <label key={option.value} className="choice">
                  <input
                    type="checkbox"
                    checked={notifications.statuses.includes(option.value)}
                    onChange={(event) => toggleStatus(option.value, event.target.checked)}
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </div>
          </div>

          <button type="button" className="button" onClick={onTestNotification}>
            发送测试通知
          </button>
        </div>
      </section>
    </div>
  );
}
