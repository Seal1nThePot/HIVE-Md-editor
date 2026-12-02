import type { ReactNode } from 'react';

const accent = 'var(--hive-accent, #c2a970)';
const art = {
  brush: <><path d="M5 9V4h14v5H5Zm14-2h2v5h-9v2"/><path d="M11 14h3v7h-3z" stroke={accent}/></>,
  bold: <path d="M7 20V4h6a4 4 0 0 1 0 8H7m6 0a4 4 0 0 1 0 8H7" strokeWidth="2.8"/>,
  italic: <path d="M11 4h9M4 20h9m3-16L8 20" strokeWidth="2.2"/>,
  underline: <><path d="M6 4v7a6 6 0 0 0 12 0V4" strokeWidth="2"/><path d="M5 21h14" stroke={accent}/></>,
  strike: <><path d="M17 6c-.8-1.4-2.6-2-5-2-2.8 0-5 1.3-5 3.5 0 1.4.7 2.2 2 2.9m6 3.2c1.2.5 2 1.5 2 2.9 0 2.4-2.1 3.5-5 3.5-2.1 0-4.4-.6-6-2.5"/><path d="M4 12h16" stroke={accent}/></>,
  fontGrow: <><path d="m4 20 5-12 5 12m-8-4h6"/><path d="m15 8 3-3 3 3m-3-3v7" stroke={accent}/></>,
  fontShrink: <><path d="m4 20 5-12 5 12m-8-4h6"/><path d="m15 9 3 3 3-3m-3-4v7" stroke={accent}/></>,
  alignTop: <><path d="M3 5h18" stroke={accent}/><path d="M5 9h14M8 13h8M5 17h14"/></>,
  alignMiddle: <><path d="M3 12h18" stroke={accent}/><path d="M6 7h12M6 17h12"/></>,
  alignBottom: <><path d="M3 19h18" stroke={accent}/><path d="M5 7h14M8 11h8M5 15h14"/></>,
  text: <><path d="m5 16 5-12h3l5 12M7 12h9"/><path d="M4 21h16" stroke="var(--ribbon-ink, #f3c782)" strokeWidth="2.6"/></>,
  fill: <><path d="m7 5 8 8m-7-8-5 6 6 6 7-7-4-4z"/><path d="M6 13l3 3 4-4" fill={accent} stroke="none"/><path d="M19 11c-3 4-2 6 0 6s3-2 0-6Z"/><path d="M4 21h16" stroke="var(--ribbon-ink, #e8c76b)" strokeWidth="2.6"/></>,
  border: <><path d="M4 4h16v13H4zm8 0v13M4 10.5h16"/><path d="M4 21h16" stroke="var(--ribbon-ink, #1b1c1e)" strokeWidth="2.6"/></>,
  colorPicker: <><path d="m4 16 9-9 4 4-9 9H4v-4Zm7-11 8 8m-6-6 3-3a3 3 0 0 1 4 4l-3 3"/><path d="M3 21h4" stroke={accent}/></>,
  noFill: <><path d="M5 5h14v14H5z"/><path d="m3 21 18-18" stroke={accent} strokeWidth="2"/></>,
  alignLeft: <><path d="M5 3v18" stroke={accent}/><path d="M8 5h12M8 10h7m-7 5h12m-12 5h7"/></>,
  alignCenter: <><path d="M12 3v18" stroke={accent}/><path d="M5 5h14M8 10h8M5 15h14M8 20h8"/></>,
  alignRight: <><path d="M19 3v18" stroke={accent}/><path d="M4 5h12m-7 5h7M4 15h12m-7 5h7"/></>,
  wrap: <><path d="M4 5h13M4 10h14v6h-9M4 20h4"/><path d="m12 13-3 3 3 3" stroke={accent}/></>,
  merge: <><path d="M3 6h18v12H3zm0 6h18"/><path d="m7 9 3 3-3 3m10-6-3 3 3 3" stroke={accent}/></>,
  split: <><path d="M3 6h18v12H3zm9 0v12"/><path d="m9 9-3 3 3 3m6-6 3 3-3 3" stroke={accent}/></>,
  money: <><path d="M7 4h10l4 5v6l-4 5H7l-4-5V9z"/><path d="M15 8h-5l-2 2 2 2h4l2 2-2 2H9m3-10v12" stroke={accent}/></>,
  percent: <><path d="m5 20 14-16"/><path d="m4 6 2-2 2 2-2 2Zm12 12 2-2 2 2-2 2Z" fill={accent} stroke={accent}/></>,
  decimal: <><path d="M12 7c-4 0-4 11 0 11s4-11 0-11Zm7 0c-3 0-3 11 0 11s3-11 0-11Z"/><circle cx="4" cy="17" r="1.3" fill={accent} stroke="none"/></>,
  tracks: <><path d="M4 4h16v16H4zm0 5h16M9 9v11m5-11v11M4 14h16"/><path d="M4 4h5v5H4z" fill={accent} stroke="none"/></>,
  sheet: <><path d="M6 3h9l4 4v14H6zm8 0v5h5M9 12h7m-7 4h7"/><path d="M3 18h4" stroke={accent}/></>,
  newSheet: <><path d="M4 3h10l4 4v5m-5-9v5h5m-14-5v18h9"/><path d="M17 13v8m-4-4h8" stroke={accent} strokeWidth="2"/></>,
  condition: <><path d="M4 4h16v16H4zm8 0v16M4 12h16"/><path d="M12 4h8v8h-8z" fill={accent} stroke="none"/><path d="m5.5 17 2-2 2 2" stroke={accent}/></>,
  fillRange: <><path d="M5 3h14v18H5zm0 8h14m-7 8v-9"/><path d="m9 16 3 3 3-3" stroke={accent}/></>,
  formula: <><path d="M17 4H7l6 8-6 8h10m-2-16 2 2m-2 14 2-2"/><path d="M3 8v8" stroke={accent}/></>,
  sort: <><path d="M4 6h12M4 11h9m-9 5h6"/><path d="M19 5v15m-3-3 3 3 3-3" stroke={accent}/></>,
  sortAsc: <><path d="M4 17h5m-5-5h8M4 7h11"/><path d="M19 20V5m-3 3 3-3 3 3" stroke={accent}/></>,
  sortDesc: <><path d="M4 7h5m-5 5h8m-8 5h11"/><path d="M19 5v15m-3-3 3 3 3-3" stroke={accent}/></>,
  filter: <><path d="M3 5h18l-6.5 7.5V18l-5 2v-7.5z"/><path d="M6 8h12" stroke={accent}/></>,
  freeze: <><path d="M4 4h16v16H4zm5 0v16M4 9h16"/><path d="M4 4h5v5H4z" fill={accent} stroke="none"/><path d="m14 15 3 3m0-3-3 3" stroke={accent}/></>,
  find: <><path d="M14 17 20 21l1.5-2-5-4M10 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Z"/><path d="M7 9 8 8l2-.5" stroke={accent}/></>,
  rowAbove: <><path d="M4 11h16v9H4zm0 4.5h16M9 11v9m6-9v9"/><path d="M12 3v6M9 6h6" stroke={accent} strokeWidth="2"/></>,
  rowBelow: <><path d="M4 4h16v9H4zm0 4.5h16M9 4v9m6-9v9"/><path d="M12 15v6m-3-3h6" stroke={accent} strokeWidth="2"/></>,
  columnBefore: <><path d="M11 4h9v16h-9zm4.5 0v16M11 9h9m-9 6h9"/><path d="M6 9v6m-3-3h6" stroke={accent} strokeWidth="2"/></>,
  columnAfter: <><path d="M4 4h9v16H4zm4.5 0v16M4 9h9m-9 6h9"/><path d="M18 9v6m-3-3h6" stroke={accent} strokeWidth="2"/></>,
  rowHeight: <><path d="M3 5h18M3 19h18"/><path d="m9 10 3-3 3 3m-6 4 3 3 3-3m-3-7v10" stroke={accent}/></>,
  columnWidth: <><path d="M5 3v18M19 3v18"/><path d="m10 9-3 3 3 3m4-6 3 3-3 3m-7-3h10" stroke={accent}/></>,
  axisMove: <><path d="M4 4v16m3-8h13"/><path d="m11 8-4 4 4 4" stroke={accent}/></>,
  axisSwap: <><path d="M4 8h16m-4-4 4 4-4 4"/><path d="M20 16H4m4-4-4 4 4 4" stroke={accent}/></>,
  check: <path d="m5 12 4 4 9-9" stroke={accent}/>,
  deleteRow: <><path d="M4 4h16v10H4zm5 0v10m6-10v10M4 9h16"/><path d="M7 19h10" strokeWidth="2"/></>,
  deleteColumn: <><path d="M4 4h10v16H4zm0 5h10M4 15h10M9 4v16"/><path d="M19 7v10" strokeWidth="2"/></>,
  arrow: <path d="m6 9 6 6 6-6" strokeWidth="2.2"/>,
  more: <><path d="m4 12 2-2 2 2-2 2Zm6 0 2-2 2 2-2 2Zm6 0 2-2 2 2-2 2Z"/><path d="M5 18h14" stroke={accent}/></>,
} satisfies Record<string, ReactNode>;

export type ExcelRibbonIconName = keyof typeof art;

export function ExcelRibbonIcon({ name, small = false }: { name: ExcelRibbonIconName; small?: boolean }) {
  return <svg className={small ? 'excel-ribbon-icon excel-ribbon-icon-small' : 'excel-ribbon-icon'}
    data-excel-ribbon-icon={name} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round"
    strokeLinejoin="round" focusable="false" aria-hidden="true">{art[name]}</svg>;
}
