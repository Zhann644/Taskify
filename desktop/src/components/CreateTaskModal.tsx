import { useEffect, useState } from 'react';
import { backend, errorMessage } from '../api';
import type { CreateTaskRequest, Task, UnitDetail, UnitSummary } from '../types';
import { formatDuration, parseDuration, splitArgs } from '../utils';

type CreateMode = 'command' | 'unit';

interface CreateTaskModalProps {
  units: UnitSummary[];
  initialUnit?: string | null;
  onClose: () => void;
  onCreated: (task: Task, attach: boolean) => void;
}

export function CreateTaskModal({ units, initialUnit, onClose, onCreated }: CreateTaskModalProps) {
  const [mode, setMode] = useState<CreateMode>(initialUnit ? 'unit' : 'command');
  const [unitName, setUnitName] = useState(initialUnit ?? units[0]?.key ?? '');
  const [unit, setUnit] = useState<UnitDetail | null>(null);
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [cwd, setCwd] = useState('');
  const [timeout, setTimeoutValue] = useState('');
  const [attach, setAttach] = useState(false);
  const [loadingUnit, setLoadingUnit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== 'unit' || !unitName) {
      setUnit(null);
      return;
    }
    let cancelled = false;
    setLoadingUnit(true);
    setError(null);
    void backend
      .getUnit(unitName)
      .then((detail) => {
        if (cancelled) return;
        setUnit(detail);
        setName(detail.manifest.name ?? '');
        setCwd(detail.cwd ?? '');
        setTimeoutValue(detail.timeoutMs ? formatDuration(detail.timeoutMs) : '');
      })
      .catch((caught) => {
        if (cancelled) return;
        setUnit(null);
        setError(errorMessage(caught));
      })
      .finally(() => {
        if (!cancelled) setLoadingUnit(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, unitName]);

  const submit = async (): Promise<void> => {
    setError(null);
    setSubmitting(true);
    try {
      let request: CreateTaskRequest;
      let attachAfter = attach;

      if (mode === 'unit') {
        if (!unit) throw new Error('select a unit first');
        const argsList = splitArgs(args);
        if (unit.commandWasString && argsList.length > 0) {
          throw new Error('this unit uses a shell-string command; put arguments in unit.json');
        }
        const timeoutMs = parseDuration(timeout) ?? unit.timeoutMs ?? undefined;
        const cwdValue = cwd.trim() || unit.cwd || undefined;
        const nameValue = name.trim() || unit.manifest.name || undefined;
        request = {
          command: [...unit.command, ...argsList],
          shell: unit.shell,
          ...(cwdValue ? { cwd: cwdValue } : {}),
          ...(nameValue ? { name: nameValue } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          ...(unit.manifest.env ? { env: unit.manifest.env } : {}),
          ...(unit.manifest.cols !== undefined ? { cols: unit.manifest.cols } : {}),
          ...(unit.manifest.rows !== undefined ? { rows: unit.manifest.rows } : {}),
          ...(unit.manifest.backend ? { backend: unit.manifest.backend } : {}),
        };
        attachAfter = attachAfter || unit.manifest.attach === true;
      } else {
        const text = command.trim();
        if (!text) throw new Error('command is required');
        const timeoutMs = parseDuration(timeout);
        request = {
          command: text,
          shell: true,
          ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
          ...(name.trim() ? { name: name.trim() } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        };
      }

      const task = await backend.createTask(request);
      onCreated(task, attachAfter);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <section className="modal create-modal">
        <header className="modal-header">
          <div>
            <h2>New task</h2>
            <p>Commands run on the daemon host, not on Windows.</p>
          </div>
          <button type="button" className="button button-ghost" onClick={onClose}>
            Close
          </button>
        </header>

        <div className="segmented">
          <button
            type="button"
            className={mode === 'command' ? 'active' : ''}
            onClick={() => setMode('command')}
          >
            Command
          </button>
          <button
            type="button"
            className={mode === 'unit' ? 'active' : ''}
            onClick={() => setMode('unit')}
          >
            Unit
          </button>
        </div>

        {mode === 'unit' && (
          <div className="field">
            <span>Unit</span>
            {units.length === 0 ? (
              <div className="muted">No units available on the server.</div>
            ) : (
              <select value={unitName} onChange={(event) => setUnitName(event.target.value)}>
                {units.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.key} — {item.name}
                  </option>
                ))}
              </select>
            )}
            {loadingUnit && <small>Loading unit…</small>}
          </div>
        )}

        {unit && mode === 'unit' && (
          <div className="unit-preview">
            <div><span>Command</span><code>{unit.command.join(' ')}</code></div>
            <div><span>Server cwd</span><code>{unit.cwd ?? '服务器默认目录'}</code></div>
            <div><span>Timeout</span><code>{formatDuration(unit.timeoutMs)}</code></div>
          </div>
        )}

        <div className="form-grid">
          <label className="field">
            <span>Name</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={mode === 'unit' ? unit?.manifest.name ?? '留空则按命令生成' : '留空则按命令生成'}
            />
          </label>
          <label className="field">
            <span>Timeout</span>
            <input
              value={timeout}
              onChange={(event) => setTimeoutValue(event.target.value)}
              placeholder="optional, e.g. 30m"
              spellCheck={false}
            />
          </label>
        </div>

        {mode === 'command' ? (
          <label className="field">
            <span>Command</span>
            <textarea
              value={command}
              onChange={(event) => setCommand(event.target.value)}
              placeholder="npm run build && npm test"
              rows={5}
              spellCheck={false}
            />
            <small>Runs through a shell on the server.</small>
          </label>
        ) : (
          <label className="field">
            <span>Extra arguments</span>
            <input
              value={args}
              onChange={(event) => setArgs(event.target.value)}
              placeholder="optional, e.g. origin main"
              spellCheck={false}
              disabled={unit?.commandWasString === true}
            />
            <small>Appended to the unit argv; not available for shell-string commands.</small>
          </label>
        )}

        <label className="field">
          <span>Server cwd</span>
          <input
            value={cwd}
            onChange={(event) => setCwd(event.target.value)}
            placeholder={mode === 'unit' ? unit?.cwd ?? '留空使用服务器默认目录' : '留空使用服务器默认目录'}
            spellCheck={false}
          />
          <small>This is a Linux path on the daemon host.</small>
        </label>

        <label className="checkbox">
          <input
            type="checkbox"
            checked={attach}
            onChange={(event) => setAttach(event.target.checked)}
          />
          <span>Open terminal immediately after creating</span>
        </label>

        {error && <div className="inline-error">{error}</div>}

        <footer className="modal-footer">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="button button-primary"
            onClick={() => void submit()}
            disabled={submitting || (mode === 'unit' && (!unit || loadingUnit))}
          >
            {submitting ? 'Creating…' : 'Create task'}
          </button>
        </footer>
      </section>
    </div>
  );
}
