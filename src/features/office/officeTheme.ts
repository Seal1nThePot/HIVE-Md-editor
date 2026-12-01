const roles = {
  workspace: '--hive-workspace-bg',
  document: '--hive-document-bg',
  ribbon: '--hive-ribbon-bg',
  header: '--hive-header-bg',
  chromeText: '--hive-ribbon-content-text',
  border: '--hive-surface-border',
  panel: '--hive-panel-bg',
  panelText: '--text',
  popup: '--hive-popup-bg',
  popupText: '--hive-popup-text',
  popupBorder: '--hive-popup-border',
  input: '--hive-input-bg',
  inputText: '--hive-input-text',
  selection: '--hive-selection-bg',
  selectionText: '--hive-selection-text',
  accent: '--hive-accent',
} as const;

export type OfficeTheme = Record<keyof typeof roles, string> & { paper: string };
export type OfficeViewMode = 'original' | 'styled';

const color = (value: string) => /^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(value);

export function officeReadingSurface(documentColor: string, accent: string) {
  const values = [1, 3, 5].map(offset => Math.round(
    255 * .84 + parseInt(documentColor.slice(offset, offset + 2), 16) * .12 +
    parseInt(accent.slice(offset, offset + 2), 16) * .04,
  ));
  return values.every(value => value >= 252) ? '#f5f4f0' :
    '#' + values.map(value => value.toString(16).padStart(2, '0')).join('');
}

export function readOfficeTheme(root: HTMLElement): OfficeTheme | null {
  const style = root.ownerDocument.defaultView?.getComputedStyle(root);
  if (!style) return null;
  const result = {} as Record<keyof typeof roles, string>;
  for (const name of Object.keys(roles) as (keyof typeof roles)[]) {
    const value = style.getPropertyValue(roles[name]).trim();
    if (!color(value)) return null;
    result[name] = value;
  }
  return { ...result, paper: officeReadingSurface(result.document, result.accent) };
}
