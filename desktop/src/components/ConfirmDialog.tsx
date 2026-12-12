import { useId } from 'react';
import { Modal } from './Modal';

interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const titleId = useId();

  return (
    <Modal
      onClose={onCancel}
      labelledBy={titleId}
      className="confirm-dialog"
      closeOnEscape={!busy}
      closeOnBackdrop={!busy}
    >
      <h2 id={titleId}>{title}</h2>
      <p>{message}</p>
      <div className="confirm-actions">
        <button type="button" className="button" onClick={onCancel} disabled={busy} data-autofocus>
          取消
        </button>
        <button
          type="button"
          className="button button-primary"
          onClick={onConfirm}
          disabled={busy}
        >
          {busy ? '处理中…' : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
