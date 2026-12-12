import { useEffect, useId, useState } from 'react';
import { backend, errorMessage } from '../api';
import type { CreateTaskRequest, Task, UnitDetail, UnitSummary } from '../types';
import { formatDuration, parseDuration, splitArgs } from '../utils';
import { CodeEditor } from './CodeEditor';
import { DirectoryPicker } from './DirectoryPicker';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { UnitSelect, type SelectOption } from './UnitSelect';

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
  const [pickerOpen, setPickerOpen] = useState(false);
  const titleId = useId();
  const formId = useId();

  const unitOptions: SelectOption[] = units.map((item) => ({
    value: item.key,
    label: item.name && item.name !== item.key ? `${item.key} · ${item.name}` : item.key,
  }));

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
      const cwdValue = cwd.trim() || undefined;

      if (mode === 'unit') {
        if (!unit) throw new Error('请先选择 Unit');
        const argsList = splitArgs(args);
        if (unit.commandWasString && argsList.length > 0) {
          throw new Error('该 Unit 使用 shell 字符串命令，请把参数写入 unit.json');
        }
        const timeoutMs = parseDuration(timeout) ?? unit.timeoutMs ?? undefined;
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
          ...(cwdValue ? { cwd: cwdValue } : {}),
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
    <>
      <Modal
        onClose={onClose}
        labelledBy={titleId}
        className="create-modal"
        closeOnEscape={!submitting}
        closeOnBackdrop={!submitting}
        ariaHidden={pickerOpen}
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
            <div className="field">
              <span>Unit</span>
              {units.length === 0 ? (
                <div className="muted">服务器上没有可用 Unit。</div>
              ) : (
                <UnitSelect
                  options={unitOptions}
                  value={unitName}
                  onChange={setUnitName}
                  disabled={submitting}
                  ariaLabel="选择 Unit"
                />
              )}
              {loadingUnit && <small>正在载入 Unit…</small>}
            </div>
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
            <div className="field">
              <span>命令</span>
              <CodeEditor
                value={command}
                onChange={setCommand}
                onSubmit={() => void submit()}
                placeholder="npm run build && npm test"
                ariaLabel="命令"
                disabled={submitting}
                autoFocus
              />
              <small>在服务器上通过 shell 执行；Tab 缩进，Enter 保持当前缩进。</small>
            </div>
          ) : (
            <label className="field">
              <span>附加参数</span>
              <input
                className="mono"
                value={args}
                onChange={(event) => setArgs(event.target.value)}
                placeholder="可选，如 origin main"
                spellCheck={false}
                disabled={submitting || unit?.commandWasString === true}
              />
              <small>追加到 Unit 的 argv；shell 字符串命令不可用。</small>
            </label>
          )}

          <div className="field">
            <span>服务器工作目录</span>
            <div className="cwd-row">
              <div
                className={`cwd-value${cwd ? '' : ' is-default'}`}
                title={cwd || '服务器默认目录'}
              >
                <Icon name="folder" size={16} />
                <span>{cwd || '服务器默认目录'}</span>
              </div>
              <button
                type="button"
                className="button"
                onClick={() => setPickerOpen(true)}
                disabled={submitting}
              >
                <Icon name="folderOpen" size={16} />
                <span>选择目录</span>
              </button>
              {cwd && (
                <button
                  type="button"
                  className="button button-ghost"
                  onClick={() => setCwd('')}
                  disabled={submitting}
                >
                  使用默认
                </button>
              )}
            </div>
            <small>路径只读；Unit 自带目录会预填，留空则使用 daemon 默认目录。</small>
          </div>

          <label className="choice create-attach">
            <input
              type="checkbox"
              checked={attach}
              onChange={(event) => setAttach(event.target.checked)}
              disabled={submitting}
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

      {pickerOpen && (
        <DirectoryPicker
          initialPath={cwd}
          onSelect={(path) => {
            setCwd(path);
            setPickerOpen(false);
          }}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </>
  );
}
