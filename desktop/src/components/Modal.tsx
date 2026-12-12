import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const modalStack: symbol[] = [];

function focusableElements(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) =>
      !element.hasAttribute('aria-hidden') &&
      (element.offsetWidth > 0 || element.offsetHeight > 0 || element.getClientRects().length > 0),
  );
}

interface ModalProps {
  onClose: () => void;
  labelledBy?: string;
  className?: string;
  backdropClassName?: string;
  children: ReactNode;
  autoFocus?: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
  closeOnEscape?: boolean;
  closeOnBackdrop?: boolean;
  trapFocus?: boolean;
  ariaHidden?: boolean;
}

/**
 * Shared modal shell: centred overlay, Escape/backdrop close, focus capture,
 * Tab trapping and focus restoration. Only the topmost modal reacts to Escape,
 * so stacked dialogs behave predictably.
 */
export function Modal({
  onClose,
  labelledBy,
  className,
  backdropClassName,
  children,
  autoFocus = true,
  initialFocusRef,
  closeOnEscape = true,
  closeOnBackdrop = true,
  trapFocus = true,
  ariaHidden = false,
}: ModalProps) {
  const dialogRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const token = Symbol('modal');
    modalStack.push(token);
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (autoFocus) {
      const preferred =
        initialFocusRef?.current ?? dialog.querySelector<HTMLElement>('[data-autofocus]');
      const target = preferred ?? focusableElements(dialog)[0] ?? dialog;
      target.focus({ preventScroll: true });
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (modalStack[modalStack.length - 1] !== token) return;

      if (event.key === 'Escape' && closeOnEscape) {
        const target = event.target;
        if (target instanceof Element && target.closest('[data-modal-escape]')) return;
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }

      if (event.key !== 'Tab' || !trapFocus) return;

      const items = focusableElements(dialog);
      if (items.length === 0) {
        event.preventDefault();
        dialog.focus({ preventScroll: true });
        return;
      }

      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;

      if (
        !(active instanceof HTMLElement) ||
        !dialog.contains(active) ||
        active === dialog ||
        !items.includes(active)
      ) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      const index = modalStack.indexOf(token);
      if (index >= 0) modalStack.splice(index, 1);
      if (previous && document.contains(previous)) {
        const insideAnotherModal = previous.closest('.modal') !== null;
        if (insideAnotherModal || modalStack.length === 0) {
          window.requestAnimationFrame(() => {
            if (document.contains(previous)) previous.focus({ preventScroll: true });
          });
        }
      }
    };
  }, [autoFocus, closeOnEscape, initialFocusRef, trapFocus]);

  return createPortal(
    <div
      className={backdropClassName ? `modal-backdrop ${backdropClassName}` : 'modal-backdrop'}
      onMouseDown={(event) => {
        if (closeOnBackdrop && event.button === 0 && event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <section
        ref={dialogRef}
        className={className ? `modal ${className}` : 'modal'}
        role="dialog"
        aria-modal="true"
        aria-hidden={ariaHidden || undefined}
        aria-labelledby={labelledBy}
        tabIndex={-1}
      >
        {children}
      </section>
    </div>,
    document.body,
  );
}
