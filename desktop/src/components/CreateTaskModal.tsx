import { useEffect, useId, useState } from 'react';
import { backend, errorMessage } from '../api';
import type { CreateTaskRequest, Task, UnitDetail, UnitSummary } from '../types';
import { formatDuration, parseDuration, splitArgs } from '../utils';
import { Icon } from './Icon';
import { Modal } from './Modal';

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
  const titleId = useId();
  const formId = useId();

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
        if (!unit) throw new Error('请先选择 Unit');
        const argsList = splitArgs(args);
        if (unit.commandWasString && argsList.length > 0) {
          throw new Error('该 Unit 使用 shell 字符串命令，请把参数写入 unit.json');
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
        if (!text) throw new Error('请输入命令');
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
    <Modal
      onClose={onClose}
      labelledBy={titleId}
      className="create-modal"
      closeOnEscape={!submitting}
      closeOnBackdrop={!submitting}
    >
      <header className="modal-header">
        <div className="modal-heading">
          <h2 id={titleId}>新建任务</h2>
          <p>命令在服务器（daemon 主机）上执行。</p>
        </div>
        <button
          type="button"
          className="icon-button modal-close"
          onClick={onClose}
          aria-label="关闭新建任务"
          title="关闭新建任务"
          disabled={submitting}
        >
          <Icon name="close" size={18} />
        </button>
      </header>

      <form
        id={formId}
        className="modal-body"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="segmented" role="group" aria-label="任务类型">
          <button
            type="button"
            className={mode === 'command' ? 'active' : ''}
            aria-pressed={mode === 'command'}
            onClick={() => setMode('command')}
          >
            命令
          </button>
          <button
            type="button"
            className={mode === 'unit' ? 'active' : ''}
            aria-pressed={mode === 'unit'}
            onClick={() => setMode('unit')}
          >
            Unit
          </button>
        </div>

        {mode === 'unit' && (
          <label className="field">
            <span>Unit</span>
            {units.length === 0 ? (
              <div className="muted">服务器上没有可用 Unit。</div>
            ) : (
              <select
                value={unitName}
                onChange={(event) => setUnitName(event.target.value)}
                data-autofocus={mode === 'unit' ? true : undefined}
              >
                {units.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.key} · {item.name}
                  </option>
                ))}
              </select>
            )}
            {loadingUnit && <small>正在载入 Unit…</small>}
          </label>
        )}

        {unit && mode === 'unit' && (
          <div className="unit-preview">
            <div>
              <span>命令</span>
              <code>{unit.command.join(' ')}</code>
            </div>
            <div>
              <span>服务器目录</span>
              <code>{unit.cwd ?? '服务器默认目录'}</code>
            </div>
            <div>
              <span>超时</span>
              <code>{formatDuration(unit.timeoutMs)}</code>
            </div>
          </div>
        )}

        <div className="form-grid">
          <label className="field">
            <span>名称</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="留空则按命令生成"
            />
          </label>
          <label className="field">
            <span>超时</span>
            <input
              value={timeout}
              onChange={(event) => setTimeoutValue(event.target.value)}
              placeholder="可选，如 30m"
              spellCheck={false}
            />
          </label>
        </div>

        {mode === 'command' ? (
          <label className="field">
            <span>命令</span>
            <textarea
              value={command}
              onChange={(event) => setCommand(event.target.value)}
              placeholder="npm run build && npm test"
              rows={5}
              spellCheck={false}
              data-autofocus={mode === 'command' ? true : undefined}
            />
            <small>在服务器上通过 shell 执行。</small>
          </label>
        ) : (
          <label className="field">
            <span>附加参数</span>
            <input
              value={args}
              onChange={(event) => setArgs(event.target.value)}
              placeholder="可选，如 origin main"
              spellCheck={false}
              disabled={unit?.commandWasString === true}
            />
            <small>追加到 Unit 的 argv；shell 字符串命令不可用。</small>
          </label>
        )}

        <label className="field">
          <span>服务器工作目录</span>
          <input
            value={cwd}
            onChange={(event) => setCwd(event.target.value)}
            placeholder="留空使用服务器默认目录"
            spellCheck={false}
          />
          <small>这是 daemon 主机上的 Linux 路径。</small>
        </label>

        <label className="choice create-attach">
          <input
            type="checkbox"
            checked={attach}
            onChange={(event) => setAttach(event.target.checked)}
          />
          <span className="control" aria-hidden="true">
            <Icon name="check" size={12} strokeWidth={2.4} />
          </span>
          <span>创建后立即打开终端</span>
        </label>

        {error && (
          <div className="inline-error" role="alert">
            <Icon name="alert" size={14} />
            <span>{error}</span>
          </div>
        )}
      </form>

      <footer className="modal-footer">
        <button type="button" className="button" onClick={onClose} disabled={submitting}>
          取消
        </button>
        <button
          type="submit"
          form={formId}
          className="button button-primary"
          disabled={submitting || (mode === 'unit' && (!unit || loadingUnit))}
        >
          {submitting ? '创建中…' : '创建任务'}
        </button>
      </footer>
    </Modal>
  );
}
