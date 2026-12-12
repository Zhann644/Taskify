import { useEffect, useState } from 'react';
import { backend, errorMessage } from '../api';
import type { ConfigView, ServerInfo } from '../types';

interface SettingsProps {
  config: ConfigView | null;
  info: ServerInfo | null;
  onSaved: (config: ConfigView) => void;
  onCleared: () => void;
}

export function Settings({ config, info, onSaved, onCleared }: SettingsProps) {
  const [serverUrl, setServerUrl] = useState(config?.serverUrl ?? '');
  const [token, setToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (config?.serverUrl) setServerUrl(config.serverUrl);
  }, [config?.serverUrl]);

  const save = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await backend.saveConfig(serverUrl, token.trim() ? token : null);
      setToken('');
      onSaved(saved);
      setNotice('Saved. Connecting…');
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  const clear = async (): Promise<void> => {
    if (!window.confirm('Remove the saved server URL and stop event subscriptions?')) return;
    setSaving(true);
    setError(null);
    try {
      await backend.clearConfig();
      onCleared();
      setServerUrl('');
      setToken('');
      setNotice('Configuration cleared.');
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="settings-page">
      <div className="page-title">
        <div>
          <h1>Settings</h1>
          <p>Connect to the Taskify daemon over Tailscale. The token is stored in Windows Credential Manager.</p>
        </div>
      </div>

      <section className="panel settings-panel">
        <label className="field">
          <span>Server URL</span>
          <input
            value={serverUrl}
            onChange={(event) => setServerUrl(event.target.value)}
            placeholder="http://server.tailnet.ts.net:7420"
            spellCheck={false}
          />
          <small>Use the daemon's Tailscale IP or MagicDNS name. No TLS is required on the tailnet.</small>
        </label>

        <label className="field">
          <span>Admin token</span>
          <input
            type="password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder={config?.hasToken ? 'saved — leave blank to keep' : 'paste token'}
            spellCheck={false}
          />
          <small>Stored via the Rust side in Windows Credential Manager; it is never sent back to the UI.</small>
        </label>

        {error && <div className="inline-error">{error}</div>}
        {notice && <div className="inline-notice">{notice}</div>}

        <div className="button-row">
          <button type="button" className="button button-primary" onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : 'Save and connect'}
          </button>
          <button type="button" className="button" onClick={() => void clear()} disabled={saving}>
            Clear configuration
          </button>
        </div>
      </section>

      {info && (
        <section className="panel">
          <h2>Server</h2>
          <div className="meta-grid">
            <div><span>Version</span><strong>{info.version}</strong></div>
            <div><span>Node</span><strong>{info.node}</strong></div>
            <div><span>Platform</span><strong>{info.platform}</strong></div>
            <div><span>PTY</span><strong>{info.ptyAvailable ? 'available' : 'fallback to pipe'}</strong></div>
            <div><span>Host</span><strong>{info.host}:{info.port}</strong></div>
            <div><span>Max tasks</span><strong>{info.maxTasks}</strong></div>
          </div>
        </section>
      )}
    </div>
  );
}
