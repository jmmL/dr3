import React, { useEffect, useRef } from 'react';

interface ModalProps {
  readonly title: string;
  readonly testId: string;
  readonly onClose: () => void;
  readonly children: React.ReactNode;
}

export const Modal: React.FC<ModalProps> = ({ title, testId, onClose, children }) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    cardRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className="modal-backdrop modal-backdrop--top" role="dialog" aria-modal="true" aria-label={title}>
      <div className="modal-card" ref={cardRef} tabIndex={-1} data-testid={testId}>
        <div className="modal-header">
          <h2>{title}</h2>
          <button type="button" className="btn-bar" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
};

export interface ConfirmRequest {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
  readonly onConfirm: () => void;
}

export const ConfirmModal: React.FC<{
  readonly request: ConfirmRequest;
  readonly onClose: () => void;
}> = ({ request, onClose }) => (
  <Modal title={request.title} testId="confirm-modal" onClose={onClose}>
    <p className="muted">{request.message}</p>
    <div className="modal-actions">
      <button type="button" className="btn-secondary" data-testid="confirm-no" onClick={onClose}>
        Cancel
      </button>
      <button
        type="button"
        className="btn-primary"
        data-testid="confirm-yes"
        onClick={() => {
          onClose();
          request.onConfirm();
        }}
      >
        {request.confirmLabel}
      </button>
    </div>
  </Modal>
);
