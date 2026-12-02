import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ToolbarTooltip } from '../../shared/ToolbarTooltip';
import { ExcelColorPalette, ExcelCustomColorPicker } from './ExcelColorPalette';
import { excelPopupBounds, excelPopupLeft } from './excelPopupBounds';
import { ExcelRibbonIcon } from './ExcelRibbonIcon';
import './excel-color.css';

export function ExcelRibbonColorArrow({ label, value, themeColors, disabled, choose, tooltipAnchor }: {
  label: string; value: string; themeColors?: string[]; disabled: boolean; choose: (value: string) => Promise<boolean>; tooltipAnchor: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const palette = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(false);
  const [mode, setMode] = useState<'palette' | 'custom'>();
  const [applying, setApplying] = useState(false);
  const busy = disabled || applying;
  const paletteId = useId();
  const pickerId = useId();

  useLayoutEffect(() => {
    const button = triggerRef.current;
    const owner = button?.closest<HTMLElement>('.office-panel');
    const view = owner?.ownerDocument.defaultView;
    if (!mode || !button || !owner || !view || !palette.current) return;
    const band = button.closest('.excel-ribbon-band');
    const group = button.closest('.excel-ribbon-group-tools');
    function place() {
      const bounds = excelPopupBounds(owner!);
      const anchor = button!.getBoundingClientRect();
      for (const popup of [palette.current, picker.current]) {
        if (!popup) continue;
        const custom = popup === picker.current;
        const width = Math.min(custom ? 292 : 234, bounds.right - bounds.left);
        const left = excelPopupLeft(anchor.left + (custom ? 8 : 0), width, bounds);
        const lower = Math.max(bounds.top, anchor.bottom + (custom ? 7 : 4));
        popup.style.width = Math.max(0, width) + 'px';
        const wanted = popup.scrollHeight + 2;
        const below = bounds.bottom - lower;
        const above = anchor.top - bounds.top - 4;
        const flip = below < wanted && above > Math.max(100, below);
        popup.style.top = (flip ? Math.max(bounds.top, anchor.top - 4 - wanted) : lower) + 'px';
        popup.style.maxHeight = Math.max(0, flip ? above : below) + 'px';
        popup.style.left = left + 'px';
      }
    }
    place();
    if (mode === 'custom') picker.current?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
    else if (returnFocus.current) {
      returnFocus.current = false;
      palette.current.querySelector<HTMLButtonElement>('.excel-color-picker-link')?.focus({ preventScroll: true });
    }
    const frame = view.requestAnimationFrame(place);
    const observer = new view.ResizeObserver(place);
    observer.observe(owner);
    band?.addEventListener('scroll', place);
    group?.addEventListener('scroll', place);
    view.addEventListener('resize', place);
    return () => {
      view.cancelAnimationFrame(frame);
      observer.disconnect();
      band?.removeEventListener('scroll', place);
      group?.removeEventListener('scroll', place);
      view.removeEventListener('resize', place);
    };
  }, [mode]);

  useEffect(() => {
    const document = root.current?.ownerDocument;
    if (!mode || !document) return;
    const dismiss = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setMode(undefined);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [mode]);

  function back() {
    returnFocus.current = true;
    setMode('palette');
  }

  async function apply(color: string) {
    if (busy) return;
    setApplying(true);
    try {
      if (await choose(color)) setMode(undefined);
    } finally {
      setApplying(false);
    }
  }

  return <div className="excel-ribbon-color-arrow" ref={root} onKeyDown={event => {
    if (!mode || event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    event.stopPropagation();
    if (mode === 'custom') back();
    else {
      setMode(undefined);
      triggerRef.current?.focus({ preventScroll: true });
    }
  }}>
    <ToolbarTooltip label={'选择' + label} description={'选择要应用到所选单元格的' + label + '。'} anchor={tooltipAnchor} disabled={!!mode}>{trigger =>
      <button {...trigger} ref={triggerRef} type="button" className="excel-ribbon-button excel-ribbon-color-picker"
        aria-label={'选择' + label} aria-haspopup="dialog" aria-expanded={!!mode}
        aria-controls={mode === 'custom' ? pickerId : mode ? paletteId : undefined}
        disabled={busy} onClick={() => setMode(mode ? undefined : 'palette')}>
        <ExcelRibbonIcon name="arrow" small/>
      </button>}
    </ToolbarTooltip>
    {mode && <div className="excel-color-popover" id={paletteId} ref={palette} role="dialog" aria-label={label + '色板'}
      inert={mode === 'custom' || undefined} aria-hidden={mode === 'custom' || undefined}>
      <ExcelColorPalette themeColors={themeColors} value={value} disabled={busy} choose={color => void apply(color)} openCustom={() => setMode('custom')}/>
    </div>}
    {mode === 'custom' && <div className="excel-color-popover excel-custom-color" id={pickerId} ref={picker} role="dialog" aria-label={label + '取色器'}>
      <ExcelCustomColorPicker value={value} disabled={busy} choose={color => void apply(color)} back={back}/>
    </div>}
  </div>;
}
