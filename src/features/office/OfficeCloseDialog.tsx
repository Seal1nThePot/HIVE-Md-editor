import { useId, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { FileText } from '../../shared/icons';
import './office-close-dialog.css';

export type OfficeCloseChoice = 'save' | 'discard' | 'cancel';

export default function OfficeCloseDialog({ owner, name, busy, error, onChoose }: {
  owner: Document;
  name: string;
  busy: boolean;
  error: string;
  onChoose: (choice: OfficeCloseChoice) => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const previous = owner.activeElement as HTMLElement | null;
    element.showModal();
    cancel.current?.focus();
    return () => {
      element.close();
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [owner]);
  useLayoutEffect(() => {
    if (busy) dialog.current?.focus();
    else cancel.current?.focus();
  }, [busy]);

  return createPortal(<dialog ref={dialog} className="office-close-dialog" tabIndex={-1}
    aria-labelledby={id + '-heading'} aria-describedby={id + '-question'} aria-busy={busy}
    onCancel={event => {
      event.preventDefault();
      if (!busy) onChoose('cancel');
    }}>
    <div className="office-close-body">
      <FileText size={22} aria-hidden="true"/>
      <div>
        <h2 id={id + '-heading'}>保存 Office 文档</h2>
        <p id={id + '-question'}>是否保存对「{name}」的修改？</p>
        {error && <p className="office-close-error" role="alert">{error}</p>}
      </div>
    </div>
    <div className="office-close-actions">
      <button type="button" className="gold-button" disabled={busy} onClick={() => onChoose('save')}>{busy ? '处理中…' : '保存'}</button>
      <button type="button" className="secondary-button office-close-discard" disabled={busy} onClick={() => onChoose('discard')}>放弃修改</button>
      <button type="button" className="secondary-button" ref={cancel} disabled={busy} onClick={() => onChoose('cancel')}>取消</button>
    </div>
  </dialog>, owner.body);
}
