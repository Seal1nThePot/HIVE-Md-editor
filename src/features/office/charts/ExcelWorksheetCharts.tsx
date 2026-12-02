import { memo, useId, type CSSProperties } from 'react';
import type { excelAxisView } from '../excelVirtualGeometry';
import { chartDash, ExcelChartCartesian } from './ExcelChartCartesian';
import { chartLegend, type LegendEntry, type Plot } from './excelChartLayout';
import { ExcelChartPie, ExcelChartRadar } from './ExcelChartPolar';
import type { ExcelChart, ExcelChartMarker } from './excelChartTypes';
import './excel-charts.css';

type Axis = ReturnType<typeof excelAxisView>;
type Rectangle = Plot;

function anchorCoordinate(marker: ExcelChartMarker, axis: Axis, horizontal: boolean) {
  return axis.axis.offset(horizontal ? marker.column : marker.row) + (horizontal ? marker.x : marker.y);
}

function logicalSize(chart: ExcelChart, horizontal: Axis, vertical: Axis): Rectangle {
  const { anchor } = chart;
  if (!anchor) return { left: 30, top: 30, width: 480, height: 288 };
  const left = anchorCoordinate(anchor.from, horizontal, true);
  const top = anchorCoordinate(anchor.from, vertical, false);
  const width = anchor.to ? anchorCoordinate(anchor.to, horizontal, true) - left : anchor.width;
  const height = anchor.to ? anchorCoordinate(anchor.to, vertical, false) - top : anchor.height;
  return { left, top, width: Math.max(0, width ?? 480), height: Math.max(0, height ?? 288) };
}

function visibleSections(origin: number, length: number, axis: Axis, bounds: number) {
  const panes = [{ low: axis.header, high: axis.bodyOrigin, logical: 0, frozen: true },
    { low: axis.bodyOrigin, high: bounds, logical: axis.frozen + axis.logical, frozen: false }];
  return panes.flatMap(pane => {
    const offset = pane.low + (origin - pane.logical) * axis.scale;
    const start = Math.max(pane.low, offset);
    const end = Math.min(pane.high, offset + length * axis.scale);
    return end <= start ? [] : [{ start, end, offset, frozen: pane.frozen }];
  });
}

function textWidth(text: string, fontSize: number) {
  return [...text].reduce((width, character) => width + (character.charCodeAt(0) > 250 ? fontSize : fontSize * .57), 0);
}

function fitText(text: string, width: number, fontSize: number) {
  if (textWidth(text, fontSize) <= width) return text;
  const letters = [...text];
  let low = 0;
  let high = letters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (textWidth(letters.slice(0, middle).join(''), fontSize) + fontSize <= width) low = middle;
    else high = middle - 1;
  }
  return letters.slice(0, low).join('') + '…';
}

function chartUsesDarkBackground(color: string | undefined) {
  if (!color) return false;
  const components = [1, 3, 5, 7].map(start => Number.parseInt(color.slice(start, start + 2), 16));
  const alpha = Number.isNaN(components[3]) ? 1 : components[3] / 255;
  const luminance = .2126 * components[0] + .7152 * components[1] + .0722 * components[2];
  return alpha * luminance + (1 - alpha) * 255 < 127;
}

function legendLayout(entries: LegendEntry[], width: number, height: number, position: string, top: number, overlay: boolean) {
  const vertical = position === 'l' || position === 'r' || position === 'tr';
  const cap = vertical ? Math.max(50, Math.min(width * .31, Math.max(...entries.map(item => textWidth(item.text, 11) + 28)))) : width - 22;
  const reserved = { left: 0, right: 0, top: 0, bottom: 0 };
  const layouts = [];
  let x = 0;
  let row = 0;
  const maxRows = vertical ? Math.max(1, Math.floor((height - top - 18) / 16)) : Math.max(1, Math.floor(height / 55));
  for (const entry of entries) {
    const needed = Math.min(cap, textWidth(entry.text, 11) + 28);
    if (x + needed > cap && x > 0) { x = 0; row++; }
    if (row >= maxRows) break;
    layouts.push({ entry, x, row, label: fitText(entry.text, cap - 24, 11) });
    if (vertical) row++;
    else x += needed;
  }
  if (layouts.length < entries.length && layouts.length) {
    const last = layouts.at(-1)!;
    last.entry = { index: -1, text: entries.slice(layouts.length - 1).map(entry => entry.text).join('、'), color: 'none' };
    last.label = '另有 ' + (entries.length - layouts.length + 1) + ' 项';
  }
  const rows = (layouts.at(-1)?.row ?? -1) + 1;
  const hintWidth = vertical ? cap : Math.max(...layouts.map(item => item.x + textWidth(item.label, 11) + 28), 0);
  const px = vertical ? position === 'l' ? 11 : width - cap - 9 : Math.max(11, (width - hintWidth) / 2);
  const py = vertical && position !== 'tr' ? Math.max(top + 6, (height - rows * 16) / 2) : position === 'b' ? height - rows * 16 - 8 : top + 5;
  if (!overlay && rows) {
    if (position === 'l') reserved.left = cap + 4;
    else if (vertical) reserved.right = cap + 5;
    else if (position === 'b') reserved.bottom = rows * 16 + 3;
    else reserved.top = rows * 16 + 4;
  }
  return { reserved, layouts, px, py };
}

const ExcelChartPicture = memo(function ExcelChartPicture({ chart, width, height }: { chart: ExcelChart; width: number; height: number }) {
  const clip = useId() + '-plot';
  const name = chart.title || chart.name;
  const activeGroup = chart.groups?.[0];
  if (chart.issue || !activeGroup) return <div className="excel-chart-unavailable" role="img" aria-label={name} style={{ width, height }}>
    <strong>{name}</strong><div>暂无法显示图表</div><small>{chart.issue ?? '没有图表数据'}</small>
  </div>;
  const pie = activeGroup.kind === 'pie' || activeGroup.kind === 'doughnut';
  const radar = activeGroup.kind === 'radar';
  const bars = activeGroup.kind === 'bar';
  const hasAxes = !pie && !radar;
  const logicalWidth = Math.max(160, Math.min(3500, width));
  const logicalHeight = Math.max(124, Math.min(2400, height));
  const titleLines = chart.title?.split('\n').slice(0, 3) ?? [];
  const titleHeight = titleLines.length > 0 ? 16 + titleLines.length * 19 : 8;
  const entries = chartLegend(chart);
  const legend = legendLayout(entries, logicalWidth, logicalHeight, chart.legend?.position ?? 'b', titleHeight, chart.legend?.overlay === true);
  const visible = (chart.axes ?? []).filter(axis => axis.visible);
  const primaryX = visible.find(axis => bars ? axis.kind === 'valAx' : axis.kind !== 'valAx' || axis.position === 'b');
  const primaryY = visible.find(axis => bars ? axis.kind !== 'valAx' : axis.kind === 'valAx' && axis.position !== 'b');
  const secondaryY = visible.find(axis => axis.position === 'r' || axis !== primaryY && axis.kind === 'valAx' && axis.crosses === 'max');
  const secondaryX = visible.find(axis => axis.position === 't');
  const leftBase = hasAxes ? (primaryY?.title ? 73 : bars ? 82 : 53) : 13;
  const rightBase = hasAxes ? (secondaryY?.title ? 71 : secondaryY ? 52 : 19) : 13;
  const topBase = secondaryX && hasAxes ? secondaryX.title ? 43 : 26 : 8;
  const bottomBase = hasAxes ? primaryX?.title ? 45 : 29 : 11;
  const left = Math.min(logicalWidth * .53, leftBase + legend.reserved.left);
  const top = Math.min(logicalHeight * .55, titleHeight + legend.reserved.top + topBase);
  const plot = { left, top, width: Math.max(30, logicalWidth - left - rightBase - legend.reserved.right),
    height: Math.max(25, logicalHeight - top - bottomBase - legend.reserved.bottom) };
  const description = `${name} · ${[...new Set(chart.groups?.map(group => group.kind))].join(' / ')}`;
  const dark = chartUsesDarkBackground(chart.background);
  const appearance = dark ? { '--excel-chart-ink': '#ffffff', '--excel-chart-grid': '#a0a7b0' } as CSSProperties : undefined;
  return <svg className="excel-chart-picture" role="img" aria-label={name} width={width} height={height}
    viewBox={`0 0 ${logicalWidth} ${logicalHeight}`} preserveAspectRatio="none" data-excel-chart={chart.id} data-chart-name={chart.name} style={appearance}>
    <title>{description}</title>
    {chart.notices?.length ? <desc>{chart.notices.join('。')}</desc> : null}
    <defs><clipPath id={clip}><rect x={plot.left} y={plot.top} width={plot.width} height={plot.height}/></clipPath></defs>
    <rect x={.5} y={.5} width={logicalWidth - 1} height={logicalHeight - 1} fill={chart.background ?? '#fff'} stroke="#b8c0cb"/>
    {titleLines.map((line, index) => <text key={index} x={logicalWidth / 2} y={23 + index * 19} textAnchor="middle" className="excel-chart-title">
      {fitText(line, logicalWidth - 28, 16)}{textWidth(line, 16) > logicalWidth - 28 && <title>{line}</title>}
    </text>)}
    {pie ? <ExcelChartPie chart={chart} group={activeGroup} plot={plot}/>
      : radar ? <ExcelChartRadar chart={chart} group={activeGroup} plot={plot}/>
        : <ExcelChartCartesian chart={chart} plot={plot} clip={clip}/>}
    {legend.layouts.length > 0 && <g className="excel-chart-legend" aria-label="图例" data-chart-legend={chart.legend?.position}>
      {legend.layouts.map(({ x, row, entry, label }) => <g key={entry.index} transform={`translate(${legend.px + x},${legend.py + row * 16})`}>
        {entry.line ? <line x1={0} x2={16} y1={7} y2={7} stroke={entry.color} strokeWidth={2} strokeDasharray={chartDash(entry.dash)}/>
          : <rect x={2} y={3} width={12} height={8} fill={entry.color}/>}
        {entry.line && entry.marker && entry.marker !== 'none' && <circle cx={8} cy={7} r={2.5} fill={entry.color}/>}
        <text x={20} y={11} data-chart-legend-label={entry.text}>{label}{label !== entry.text && <title>{entry.text}</title>}</text>
      </g>)}
    </g>}
    {chart.notices?.length ? <g className="excel-chart-notice" role="img" aria-label={chart.notices.join('。')}>
      <title>{chart.notices.join('。')}</title><circle cx={logicalWidth - 12} cy={12} r={7}/><text x={logicalWidth - 12} y={15} textAnchor="middle">i</text>
    </g> : null}
  </svg>;
});

export function ExcelWorksheetCharts({ charts, horizontal, vertical, bounds }: { charts: ExcelChart[]; horizontal: Axis; vertical: Axis;
  bounds: { width: number; height: number } }) {
  return <>{charts.flatMap(chart => {
    const size = logicalSize(chart, horizontal, vertical);
    const width = size.width * horizontal.scale;
    const height = size.height * vertical.scale;
    if (width < 1 || height < 1) return [];
    return visibleSections(size.left, size.width, horizontal, bounds.width).flatMap(x =>
      visibleSections(size.top, size.height, vertical, bounds.height).map(y => ({ x, y }))).map(({ x, y }, index) =>
      <div className="excel-worksheet-chart" key={chart.id + ':' + Number(x.frozen) + ':' + Number(y.frozen)}
        aria-hidden={index > 0 || undefined} style={{ left: x.start, top: y.start, width: x.end - x.start, height: y.end - y.start,
          zIndex: x.frozen || y.frozen ? 4 : 2 }}>
        <div className="excel-worksheet-chart-content" style={{ left: x.offset - x.start, top: y.offset - y.start,
          transform: `scale(${horizontal.scale},${vertical.scale})` }}>
          <ExcelChartPicture chart={chart} width={size.width} height={size.height}/>
        </div>
      </div>);
  })}</>;
}

export function ExcelChartsheet({ charts, width, height }: { charts: ExcelChart[]; width: number; height: number }) {
  const chartWidth = Math.max(180, Math.min(1180, width - 32));
  return <div className="excel-chartsheet">
    {charts.map(chart => {
      const intrinsicWidth = chart.anchor?.width || 720;
      const intrinsicHeight = chart.anchor?.height || 432;
      const chartHeight = Math.max(140, Math.min(Math.max(140, height - 26), chartWidth * intrinsicHeight / intrinsicWidth));
      return <ExcelChartPicture key={chart.id} chart={chart} width={chartWidth} height={chartHeight}/>;
    })}
    {charts.length === 0 && <p role="status">这张图表工作表内没有可读取的图表。</p>}
  </div>;
}
