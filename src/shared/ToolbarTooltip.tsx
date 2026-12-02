import { useCallback, useEffect, useId, useRef, useState, type FocusEventHandler, type MouseEventHandler, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './toolbar-tooltip.css';

type Trigger = {
  'aria-describedby'?: string;
  'data-toolbar-highlight'?: true;
  onMouseEnter: MouseEventHandler<HTMLElement>;
  onMouseLeave: MouseEventHandler<HTMLElement>;
  onFocus: FocusEventHandler<HTMLElement>;
  onBlur: FocusEventHandler<HTMLElement>;
};

type TooltipProps = {
  label: string;
  description: string;
  anchor?: string;
  disabled?: boolean;
  children: (trigger: Trigger) => ReactNode;
};

const openTooltips = new WeakMap<Document, { token: object; dismiss: () => void }>();

export function ToolbarTooltip({ label, description, anchor, disabled, children }: TooltipProps) {
  const id = useId();
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const owner = target?.ownerDocument;
  const view = owner?.defaultView;
  const show = !disabled && target?.isConnected && owner && view;
  const activeDocument = useRef<Document | null>(null);
  const token = useRef({});
  const release = useCallback(() => {
    const document = activeDocument.current;
    if (document && openTooltips.get(document)?.token === token.current) openTooltips.delete(document);
    activeDocument.current = null;
  }, []);
  const dismiss = useCallback(() => {
    release();
    setTarget(null);
  }, [release]);

  function activate(element: HTMLElement) {
    const document = element.ownerDocument;
    if (disabled || !element.isConnected) return;
    if (activeDocument.current !== document || openTooltips.get(document)?.token !== token.current) {
      release();
      openTooltips.get(document)?.dismiss();
      openTooltips.set(document, { token: token.current, dismiss });
      activeDocument.current = document;
    }
    setTarget(element);
  }

  useEffect(() => {
    if (disabled) dismiss();
  }, [disabled, dismiss]);
  useEffect(() => release, [release]);

  useEffect(() => {
    if (!show || !target) return;
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss(); };
    const focus = (event: Event) => { if (!target.contains(event.target as Node)) dismiss(); };
    owner.addEventListener('keydown', key, true);
    owner.addEventListener('focusin', focus, true);
    owner.addEventListener('click', dismiss, true);
    view.addEventListener('resize', dismiss);
    view.addEventListener('scroll', dismiss, true);
    view.addEventListener('blur', dismiss);
    return () => {
      owner.removeEventListener('keydown', key, true);
      owner.removeEventListener('focusin', focus, true);
      owner.removeEventListener('click', dismiss, true);
      view.removeEventListener('resize', dismiss);
      view.removeEventListener('scroll', dismiss, true);
      view.removeEventListener('blur', dismiss);
    };
  }, [show, owner, view, target, dismiss]);

  const left = target?.getBoundingClientRect().left ?? 0;
  const anchorBottom = (anchor ? target?.closest(anchor) ?? target : target)?.getBoundingClientRect().bottom ?? 0;
  return <>
    {children({
      'aria-describedby': show ? id : undefined,
      'data-toolbar-highlight': show ? true : undefined,
      onMouseEnter: event => activate(event.currentTarget),
      onMouseLeave: dismiss,
      onFocus: event => { if ((event.target as HTMLElement).matches(':focus-visible')) activate(event.currentTarget); },
      onBlur: dismiss,
    })}
    {show && createPortal(
      <div id={id} className="ribbon-tool-tooltip" role="tooltip" style={{
        left: Math.max(8, Math.min(left, view.innerWidth - 268)),
        top: Math.max(8, Math.min(anchorBottom + 7, view.innerHeight - 96)),
      }}>
        <strong>{label}</strong>
        <span>{description}</span>
      </div>,
      owner.body,
    )}
  </>;
}
