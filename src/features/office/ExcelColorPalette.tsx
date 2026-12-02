import { useId, useState, type PointerEvent } from 'react';
import { ExcelRibbonIcon } from './ExcelRibbonIcon';

export const excelHexColor = /^#[0-9a-f]{6}$/i;
const defaultTheme = ['#FFFFFF', '#000000', '#E7E6E6', '#44546A', '#4472C4', '#ED7D31', '#A5A5A5', '#FFC000', '#5B9BD5', '#70AD47'];
const themeNames = ['浅色 1', '深色 1', '浅色 2', '深色 2', '强调色 1', '强调色 2', '强调色 3', '强调色 4', '强调色 5', '强调色 6'];
const standardColors = ['#C00000', '#FF0000', '#FFC000', '#FFFF00', '#92D050', '#00B050', '#00B0F0', '#0070C0', '#002060', '#7030A0'];
const standardNames = ['深红', '红', '橙', '黄', '浅绿', '绿', '青', '蓝', '深蓝', '紫'];
const tints = [0.8, 0.6, 0.4, -0.25, -0.5];
const lightTints = [-0.05, -0.15, -0.25, -0.35, -0.5];
const darkTints = [0.5, 0.35, 0.25, 0.15, 0.05];

function rgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

function hex(channels: number[]) {
  return '#' + channels.map(value => Math.round(Math.min(255, Math.max(0, value))).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function tint(color: string, row: number) {
  const channels = rgb(color);
  const high = Math.max(...channels) / 255;
  const low = Math.min(...channels) / 255;
  const lightness = (high + low) / 2;
  const amount = (lightness > 0.9 ? lightTints : lightness < 0.1 ? darkTints : tints)[row];
  const adjusted = amount < 0 ? lightness * (1 + amount) : lightness + (1 - lightness) * amount;
  const contrast = high === low ? 0 : (1 - Math.abs(2 * adjusted - 1)) / (1 - Math.abs(2 * lightness - 1));
  return hex(channels.map(channel => adjusted * 255 + (channel - lightness * 255) * contrast));
}

export function ExcelColorPalette({ themeColors, value, choose, openCustom, disabled }: {
  themeColors?: string[]; value: string; choose: (value: string) => void; openCustom: () => void; disabled?: boolean;
}) {
  const theme = defaultTheme.map((fallback, index) => excelHexColor.test(themeColors?.[index] ?? '') ? themeColors![index] : fallback);
  const swatch = (color: string, name: string, kind: string) => {
    const label = name + ' ' + color;
    return <button type="button" key={name} className="excel-color-swatch" data-color={color} data-color-kind={kind}
      aria-label={label} title={label} aria-pressed={color.toUpperCase() === value.toUpperCase()} disabled={disabled}
      style={{ backgroundColor: color }} onClick={() => choose(color)}/>;
  };
  return <>
    <div className="excel-color-heading">主题色</div>
    <div className="excel-color-swatches" role="group" aria-label="主题色">
      {theme.map((color, index) => swatch(color, themeNames[index], 'theme'))}
      {[0, 1, 2, 3, 4].flatMap(row => theme.map((color, index) =>
        swatch(tint(color, row), themeNames[index] + ' 色阶 ' + (row + 1), 'theme-variant')))}
    </div>
    <div className="excel-color-heading">标准色</div>
    <div className="excel-color-swatches" role="group" aria-label="标准色">
      {standardColors.map((color, index) => swatch(color, standardNames[index], 'standard'))}
    </div>
    <button className="excel-color-picker-link" type="button" disabled={disabled} onClick={openCustom}>
      <ExcelRibbonIcon name="colorPicker" small/>取色器
    </button>
  </>;
}

type Hsv = { hue: number; saturation: number; brightness: number };

function hsv(channels: [number, number, number], previousHue: number): Hsv {
  const [red, green, blue] = channels.map(value => value / 255);
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const span = max - min;
  let hue = previousHue;
  if (span > 0) {
    const sector = max === red ? (green - blue) / span : max === green ? (blue - red) / span + 2 : (red - green) / span + 4;
    hue = (sector * 60 + 360) % 360;
  }
  return { hue, saturation: max === 0 ? 0 : span / max, brightness: max };
}

function hsvHex({ hue, saturation, brightness }: Hsv) {
  const channel = (offset: number) => {
    const position = (offset + hue / 60) % 6;
    return brightness * (1 - saturation * Math.max(0, Math.min(position, 4 - position, 1))) * 255;
  };
  return hex([channel(5), channel(3), channel(1)]);
}

export function ExcelCustomColorPicker({ value, choose, back, disabled }: {
  value: string; choose: (value: string) => void; back: () => void; disabled?: boolean;
}) {
  const [shade, setShade] = useState(() => hsv(rgb(value), 0));
  const [typedHex, setTypedHex] = useState<string>();
  const hueId = useId();
  const current = hsvHex(shade);
  const channels = rgb(current);
  const chooseLocation = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const unit = (size: number) => Math.max(0, Math.min(1, size));
    setShade({ ...shade, saturation: unit((event.clientX - bounds.left) / bounds.width),
      brightness: 1 - unit((event.clientY - bounds.top) / bounds.height) });
    setTypedHex(undefined);
  };
  return <form onSubmit={event => { event.preventDefault(); if (!disabled) choose(current); }}>
    <div className="excel-custom-color-area" style={{ backgroundColor: 'hsl(' + shade.hue + ' 100% 50%)' }}
      onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); chooseLocation(event); }}
      onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) chooseLocation(event); }}>
      <span style={{ left: shade.saturation * 100 + '%', top: (1 - shade.brightness) * 100 + '%', backgroundColor: current }}/>
    </div>
    <div className="excel-custom-color-hue">
      <span className="excel-custom-color-sample" style={{ backgroundColor: current }} aria-hidden="true"/>
      <label htmlFor={hueId} className="excel-color-sr-only">色相</label>
      <input id={hueId} type="range" min={0} max={359} value={shade.hue}
        onChange={event => { setShade({ ...shade, hue: event.currentTarget.valueAsNumber }); setTypedHex(undefined); }}/>
    </div>
    <div className="excel-custom-color-values">
      {channels.map((channel, index) => <label key={index}>{['R', 'G', 'B'][index]}
        <input type="number" min={0} max={255} value={channel}
          onChange={event => {
            const next: [number, number, number] = [...channels];
            next[index] = Math.max(0, Math.min(255, event.currentTarget.valueAsNumber || 0));
            setShade(hsv(next, shade.hue)); setTypedHex(undefined);
          }}/>
      </label>)}
      <label>HEX<input value={typedHex ?? current} maxLength={7} spellCheck={false} pattern="#[0-9a-fA-F]{6}"
        onChange={event => {
          const value = event.currentTarget.value;
          setTypedHex(value);
          if (excelHexColor.test(value)) setShade(hsv(rgb(value), shade.hue));
        }}/></label>
    </div>
    <div className="excel-custom-color-actions">
      <button type="button" onClick={back}>返回色板</button>
      <button type="submit" disabled={disabled || typedHex !== undefined && !excelHexColor.test(typedHex)}>应用颜色</button>
    </div>
  </form>;
}
