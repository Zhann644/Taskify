import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from './Icon';

export interface SelectOption {
  value: string;
  label: string;
}

interface UnitSelectProps {
  options: SelectOption[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  ariaLabel?: string;
}

/**
 * Compact listbox used instead of a native <select>. Supports arrow keys,
 * Home/End, Enter, Escape, outside-click close and an SVG selected marker.
 */
export function UnitSelect({ options, value, onChange, disabled = false, ariaLabel }: UnitSelectProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const baseId = useId();
  const listId = `${baseId}-list`;

  const selectedIndex = options.findIndex((option) => option.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;
  const active = options.length > 0 ? Math.min(activeIndex, options.length - 1) : -1;

  const openMenu = (index?: number): void => {
    if (disabled || options.length === 0) return;
    setActiveIndex(Math.max(0, Math.min(index ?? (selectedIndex >= 0 ? selectedIndex : 0), options.length - 1)));
    setOpen(true);
  };

  const closeMenu = (focusButton: boolean): void => {
    setOpen(false);
    if (focusButton) {
      window.requestAnimationFrame(() => buttonRef.current?.focus());
    }
  };

  const select = (next: string): void => {
    onChange(next);
    closeMenu(true);
  };

  useEffect(() => {
    if (open) listRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const option = listRef.current?.querySelector<HTMLElement>(`#${CSS.escape(`${listId}-${active}`)}`);
    option?.scrollIntoView({ block: 'nearest' });
  }, [active, listId, open]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (event: MouseEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [open]);

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      openMenu(selectedIndex >= 0 ? selectedIndex : 0);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      openMenu(options.length - 1);
    }
  };

  const handleListKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (options.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((current) => (Math.min(current, options.length - 1) + 1) % options.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((current) => (Math.min(current, options.length - 1) - 1 + options.length) % options.length);
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(options.length - 1);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      select(options[active].value);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    if (event.key === 'Tab') {
      closeMenu(true);
    }
  };

  return (
    <div className="select-menu" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className={`select-trigger${open ? ' open' : ''}`}
        disabled={disabled || options.length === 0}
        aria-label={ariaLabel ?? '选择 Unit'}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => (open ? closeMenu(false) : openMenu())}
        onKeyDown={handleTriggerKeyDown}
        data-modal-escape={open ? '1' : undefined}
        data-autofocus={options.length > 0 ? true : undefined}
      >
        <span className={`select-value${selected ? '' : ' placeholder'}`}>
          {selected?.label ?? '选择 Unit'}
        </span>
        <Icon name="chevronDown" size={16} className="select-chevron" />
      </button>

      {open && (
        <div
          ref={listRef}
          id={listId}
          className="select-popover"
          role="listbox"
          aria-label="Unit 列表"
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          tabIndex={0}
          data-modal-escape="1"
          onKeyDown={handleListKeyDown}
        >
          {options.map((option, index) => (
            <div
              key={option.value}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={option.value === value}
              className={`select-option${index === active ? ' active' : ''}${option.value === value ? ' selected' : ''}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => select(option.value)}
            >
              <span className="select-option-label">{option.label}</span>
              <span className="select-option-check">
                {option.value === value && <Icon name="check" size={14} />}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
