import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { backend, errorMessage } from '../api';
import type { FsEntry, FsListing } from '../types';
import { Icon } from './Icon';
import { Modal } from './Modal';

interface DirectoryPickerProps {
  initialPath: string;
  onSelect: (path: string) => void;
  onClose: () => void;
}

interface Crumb {
  label: string;
  path: string;
}

function buildCrumbs(path: string): Crumb[] {
  if (!path.startsWith('/')) return [];
  const crumbs: Crumb[] = [];
  let current = '';
  for (const part of path.split('/').filter(Boolean)) {
    current += `/${part}`;
    crumbs.push({ label: part, path: current });
  }
  return crumbs;
}

export function DirectoryPicker({ initialPath, onSelect, onClose }: DirectoryPickerProps) {
  const [listing, setListing] = useState<FsListing | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);
  const newInputRef = useRef<HTMLInputElement | null>(null);
  const newButtonRef = useRef<HTMLButtonElement | null>(null);
  const requestSeq = useRef(0);
  const requestPathRef = useRef<string | null>(initialPath.trim() ? initialPath.trim() : null);
  const titleId = useId();
  const listId = useId();

  const entries = listing?.entries ?? [];
  const selectedIndex = selectedPath ? entries.findIndex((entry) => entry.path === selectedPath) : -1;
  const crumbs = listing ? buildCrumbs(listing.path) : [];
  const chosen = selectedPath ?? listing?.path ?? '';

  const load = async (path: string | null, hidden: boolean, select?: string | null): Promise<void> => {
    const seq = requestSeq.current + 1;
    requestSeq.current = seq;
    requestPathRef.current = path;
    setLoading(true);
    setError(null);
    try {
      const next = await backend.listDirectories(path, hidden);
      if (seq !== requestSeq.current) return;
      setListing(next);
      setSelectedPath(select ?? next.path);
    } catch (caught) {
      if (seq !== requestSeq.current) return;
      setError(errorMessage(caught));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  };

  useEffect(() => {
    void load(initialPath.trim() ? initialPath.trim() : null, false);
  }, []);

  useEffect(() => {
    if (!creating) return;
    window.requestAnimationFrame(() => {
      newInputRef.current?.focus();
      newInputRef.current?.select();
    });
  }, [creating]);

  // Keep the selected row visible after keyboard navigation.
  useEffect(() => {
    if (selectedIndex < 0) return;
    const row = listRef.current?.querySelector<HTMLElement>(`#${CSS.escape(`${listId}-${selectedIndex}`)}`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [listId, selectedIndex]);

  const goHome = (): void => {
    void load(null, showHidden);
  };

  const goUp = (): void => {
    if (!listing?.parent) return;
    void load(listing.parent, showHidden);
  };

  const navigate = (path: string): void => {
    void load(path, showHidden);
  };

  const enter = (entry: FsEntry): void => {
    void load(entry.path, showHidden);
  };

  const toggleHidden = (): void => {
    const next = !showHidden;
    setShowHidden(next);
    void load(listing?.path ?? null, next);
  };

  const selectEntry = (entry: FsEntry): void => {
    setSelectedPath(entry.path);
    listRef.current?.focus();
  };

  const startCreating = (): void => {
    if (!listing || loading) return;
    setCreating(true);
    setNewName('');
    setError(null);
  };

  const cancelCreating = (): void => {
    setCreating(false);
    setNewName('');
    window.requestAnimationFrame(() => newButtonRef.current?.focus());
  };

  const createFolder = async (): Promise<void> => {
    if (!listing || loading) return;
    const name = newName.trim();
    if (!name) {
      setError('请输入文件夹名称');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const created = await backend.createDirectory(listing.path, name);
      setNewName('');
      setCreating(false);
      await load(listing.path, showHidden, created);
      window.requestAnimationFrame(() => listRef.current?.focus());
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  const moveSelection = (direction: 1 | -1): void => {
    if (entries.length === 0) return;
    if (selectedIndex < 0) {
      setSelectedPath(direction === 1 ? entries[0].path : entries[entries.length - 1].path);
      return;
    }
    const next = (selectedIndex + direction + entries.length) % entries.length;
    setSelectedPath(entries[next].path);
  };

  const handleListKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveSelection(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveSelection(-1);
      return;
    }
    if (event.key === 'Home' && entries.length > 0) {
      event.preventDefault();
      setSelectedPath(entries[0].path);
      return;
    }
    if (event.key === 'End' && entries.length > 0) {
      event.preventDefault();
      setSelectedPath(entries[entries.length - 1].path);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (selectedIndex >= 0) enter(entries[selectedIndex]);
      return;
    }
    if (event.key === 'Backspace') {
      event.preventDefault();
      goUp();
    }
  };

  return (
    <Modal
      onClose={onClose}
      labelledBy={titleId}
      className="directory-picker"
      closeOnBackdrop={!saving}
      closeOnEscape={!saving}
    >
      <header className="modal-header">
        <div className="modal-heading">
          <h2 id={titleId}>选择执行目录</h2>
          <p>daemon 主机上的目录；路径只读，通过面包屑导航。</p>
        </div>
        <button
          type="button"
          className="icon-button modal-close"
          onClick={onClose}
          aria-label="关闭目录选择"
          title="关闭目录选择"
          disabled={saving}
        >
          <Icon name="close" size={18} />
        </button>
      </header>

      <div className="modal-body picker-body">
        <div className="picker-pathbar">
          <button
            type="button"
            className="icon-button"
            onClick={goHome}
            aria-label="主目录"
            title="主目录"
          >
            <Icon name="home" size={16} />
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={goUp}
            disabled={!listing?.parent || loading}
            aria-label="上级目录"
            title="上级目录"
          >
            <Icon name="arrowUp" size={16} />
          </button>
          <div className="picker-crumbs" title={listing?.path ?? ''}>
            <button type="button" className="picker-crumb" onClick={goHome}>
              主目录
            </button>
            {crumbs.length === 0 && <span className="picker-sep">/</span>}
            {crumbs.map((crumb, index) => (
              <Fragment key={crumb.path}>
                <span className="picker-sep">/</span>
                <button
                  type="button"
                  className={`picker-crumb${index === crumbs.length - 1 ? ' current' : ''}`}
                  onClick={() => navigate(crumb.path)}
                  disabled={index === crumbs.length - 1}
                >
                  {crumb.label}
                </button>
              </Fragment>
            ))}
          </div>
          {loading && <span className="picker-loading">载入中…</span>}
        </div>

        {creating && (
          <form
            className="picker-new"
            onSubmit={(event) => {
              event.preventDefault();
              void createFolder();
            }}
          >
            <Icon name="folder" size={16} />
            <input
              ref={newInputRef}
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder="新文件夹名称"
              aria-label="新文件夹名称"
              spellCheck={false}
              disabled={saving}
              data-modal-escape="1"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  cancelCreating();
                }
              }}
            />
            <button type="submit" className="button" disabled={saving || loading}>
              {saving ? '创建中…' : '创建'}
            </button>
            <button type="button" className="button button-ghost" onClick={cancelCreating} disabled={saving}>
              取消
            </button>
          </form>
        )}

        {error && (
          <div className="inline-error" role="alert">
            <Icon name="alert" size={14} />
            <span>{error}</span>
            {!creating && (
              <button
                type="button"
                className="button button-ghost inline-error-action"
                onClick={() => void load(requestPathRef.current, showHidden)}
              >
                重试
              </button>
            )}
          </div>
        )}

        <div
          ref={listRef}
          className="picker-list"
          role="listbox"
          aria-label="目录列表"
          aria-busy={loading}
          aria-activedescendant={selectedIndex >= 0 ? `${listId}-${selectedIndex}` : undefined}
          tabIndex={0}
          data-autofocus
          onKeyDown={handleListKeyDown}
        >
          {!listing && loading && <div className="picker-empty">正在载入目录…</div>}
          {!listing && !loading && !error && <div className="picker-empty">没有可用目录。</div>}
          {!listing && !loading && error && <div className="picker-empty">目录不可用，可返回主目录。</div>}
          {listing && entries.length === 0 && !loading && <div className="picker-empty">没有子目录。</div>}

          {entries.map((entry, index) => (
            <div
              key={entry.path}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={selectedPath === entry.path}
              className={`picker-entry${selectedPath === entry.path ? ' selected' : ''}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => selectEntry(entry)}
              onDoubleClick={() => enter(entry)}
            >
              <Icon name={selectedPath === entry.path ? 'folderOpen' : 'folder'} size={16} />
              <span className="picker-entry-name">{entry.name}</span>
              {entry.hidden && <span className="picker-hidden-tag">隐藏</span>}
              <Icon name="chevronRight" size={16} className="picker-entry-chevron" />
            </div>
          ))}

          {listing?.truncated && (
            <div className="picker-note">目录过多，仅显示前 500 项。</div>
          )}
        </div>
      </div>

      <footer className="modal-footer picker-footer">
        <div className="picker-footer-left">
          <button
            ref={newButtonRef}
            type="button"
            className="button button-ghost"
            onClick={startCreating}
            disabled={!listing || loading || saving}
          >
            <Icon name="plus" size={16} />
            <span>新建文件夹</span>
          </button>
          <button
            type="button"
            className={`button button-ghost${showHidden ? ' is-on' : ''}`}
            aria-pressed={showHidden}
            onClick={toggleHidden}
            disabled={loading || saving}
          >
            显示隐藏
          </button>
        </div>
        <div className="picker-footer-right">
          <span className="picker-chosen" title={chosen}>
            {chosen ? `已选：${chosen}` : '未选择目录'}
          </span>
          <button type="button" className="button" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button
            type="button"
            className="button button-primary"
            onClick={() => chosen && onSelect(chosen)}
            disabled={!listing || loading || saving}
          >
            选择此目录
          </button>
        </div>
      </footer>
    </Modal>
  );
}
