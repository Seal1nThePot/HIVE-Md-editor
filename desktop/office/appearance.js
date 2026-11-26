'use strict';

window.hiveOfficeCreateAppearance = function(owner) {
  const root = document.documentElement;
  const roles = [
    'workspace', 'document', 'ribbon', 'header', 'chromeText', 'border', 'panel', 'panelText',
    'popup', 'popupText', 'popupBorder', 'input', 'inputText', 'selection', 'selectionText', 'accent', 'paper',
  ];
  const hex = /^#[\da-f]{6}(?:[\da-f]{2})?$/i;
  let api;
  let paper;
  let baseline;
  let renderedMode = 'original';
  let theme;
  let stylesReady = false;
  root.dataset.hiveOfficeFrame = '';

  // The document's content colors are managed by the document. The vendor
  // theme selector must not turn on its separate content-inversion mode.
  for (const key of ['ui-theme-id', 'ui-theme-type', 'ui-theme-content-dark']) {
    try { localStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
  }

  function validTheme(value) {
    return value && typeof value === 'object' && roles.every(role => typeof value[role] === 'string' && hex.test(value[role]));
  }
  function isDark(color) {
    const [r, g, b] = [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16) / 255);
    return .213 * r + .715 * g + .072 * b < .43;
  }
  function applyChrome(value) {
    if (!validTheme(value)) throw new Error('Office 主题色值无效。');
    theme = value;
    root.dataset.hiveOfficeTheme = '';
    for (const name of roles) root.style.setProperty('--hive-office-' + name.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase()), theme[name]);
    root.dataset.hiveOfficeRails = isDark(theme.panel) ? 'dark' : 'light';
    root.dataset.hiveOfficeHeader = isDark(theme.header) ? 'dark' : 'light';
    root.dataset.hiveOfficeToolbar = isDark(theme.ribbon) ? 'dark' : 'light';
    root.dataset.hiveOfficePopup = isDark(theme.popup) ? 'dark' : 'light';
  }

  function bind(editor) {
    if (api === editor) return;
    api = editor;
    const contentDark = editor.asc_setContentDarkMode;
    if (typeof contentDark === 'function') {
      contentDark.call(editor, false);
      editor.asc_setContentDarkMode = () => contentDark.call(editor, false);
    }
  }

  function updatePaper(nextMode) {
    const wanted = nextMode === 'styled' ? theme.paper : null;
    if (wanted === paper) return;
    const rgb = wanted ? [1, 3, 5].map(offset => parseInt(wanted.slice(offset, offset + 2), 16)) : null;
    if (owner.kind === 'word') {
      // Pinned 9.1.0: nOb = getPageBackgroundColor, Wjd = display cache repaint.
      // Explicit page background and contents are drawn after this default.
      if (typeof api.nOb !== 'function' || typeof api.Wjd !== 'function' ||
          !Number.isInteger(api.nOb()?.rb) || !Number.isInteger(api.nOb()?.Sc) || !Number.isInteger(api.nOb()?.Lb))
        throw new Error('当前 Word 内核不支持风格化页面。');
      baseline ??= { method: api.nOb, inherited: !Object.hasOwn(api, 'nOb') };
      if (rgb) api.nOb = () => ({ rb: rgb[0], Sc: rgb[1], Lb: rgb[2] });
      else if (baseline.inherited) delete api.nOb;
      else api.nOb = baseline.method;
      api.Wjd();
    } else {
      // Pinned 9.1.0: workbook defaults share the WorksheetView settings for
      // all sheets. AAa is the default drawing state, not a cell style.
      const workbook = api.xa;
      const cellDefaults = workbook?.aV?.WLb?.cells?.AAa;
      const sheet = workbook?.nc?.();
      if (!cellDefaults?.background || typeof sheet?.wd !== 'function')
        throw new Error('当前 Excel 内核不支持风格化工作表。');
      baseline ??= cellDefaults.background;
      cellDefaults.background = rgb ? new baseline.constructor(...rgb) : baseline;
      sheet.wd();
    }
    paper = wanted;
  }

  function apply({ palette, mode }) {
    if (mode !== 'original' && mode !== 'styled') throw new Error('Office 显示模式无效。');
    applyChrome(palette);
    if (!stylesReady || !api) return { mode: renderedMode, applied: false };
    // Set only native perimeter colors. Page and cell colors use dedicated
    // view defaults above and remain independent of the chrome skin.
    api.asc_setSkin?.({ 'canvas-background': theme.workspace.slice(0, 7), 'canvas-page-border': theme.border.slice(0, 7) });
    updatePaper(mode);
    renderedMode = mode;
    return { mode: renderedMode, applied: true };
  }

  if (owner.palette) applyChrome(owner.palette);
  return { bind, apply, ready() { stylesReady = true; } };
};
