import type { ReactNode } from 'react';
import { axesFor, categoryScale, dateScale, formatChartTick, numberScale, pointLabel, type Plot, type Scale } from './excelChartLayout';
import type { ExcelChart, ExcelChartAxis, ExcelChartGroup, ExcelChartPoint, ExcelChartSeries } from './excelChartTypes';

type XY = { x: number; y: number };
type Interval = { start: number; end: number };
type SeriesPoint = { point: ExcelChartPoint; interval: Interval };
type Group = { source: ExcelChartGroup; category?: ExcelChartAxis; value?: ExcelChartAxis; data: SeriesPoint[][];
  bars: boolean; horizontal: boolean; xy: boolean; shares: boolean };
type Positioned = Group & { categories: Scale; numbers: Scale };

function intervals(chart: ExcelChart, group: ExcelChartGroup): SeriesPoint[][] {
  const stacking = group.grouping === 'stacked' || group.grouping === 'percentStacked';
  const normalized = group.grouping === 'percentStacked';
  const totals = new Map<number, { positive: number; negative: number }>();
  if (normalized) for (const series of group.series) for (const { index, value, hidden } of series.points) {
    if (value == null || hidden) continue;
    const total = totals.get(index) ?? { positive: 0, negative: 0 };
    if (value >= 0) total.positive += value;
    else total.negative -= value;
    totals.set(index, total);
  }
  const positive = new Map<number, number>();
  const negative = new Map<number, number>();
  return group.series.map(series => series.points.flatMap(point => {
    if (point.hidden || point.value == null && chart.blanks === 'span') return [];
    const value = point.value ?? (chart.blanks === 'zero' || stacking ? 0 : NaN);
    const accumulated = value >= 0 ? positive : negative;
    const start = stacking ? accumulated.get(point.index) ?? 0 : 0;
    const total = totals.get(point.index);
    const normalizer = normalized ? (value >= 0 ? total?.positive : total?.negative) || 1 : 1;
    const end = start + value / normalizer;
    if (stacking && Number.isFinite(end)) accumulated.set(point.index, end);
    return [{ point, interval: { start, end } }];
  }));
}

function axisBaseline(scale: Scale, axis?: ExcelChartAxis) {
  const base = axis?.crossesAt ?? (axis?.crosses === 'max' ? scale.max : axis?.crosses === 'min' ? scale.min : 0);
  return scale.accepts(base) ? Math.max(scale.min, Math.min(scale.max, base)) : scale.min;
}

const dashStyles: Record<string, string> = {
  dot: '2 2', sysDot: '2 2', dash: '6 3', sysDash: '4 3', lgDash: '8 3', dashDot: '6 2 2 2', sysDashDot: '4 2 2 2',
  lgDashDot: '8 2 2 2', lgDashDotDot: '8 2 2 2 2 2', sysDashDotDot: '4 2 2 2 2 2',
};
export const chartDash = (dash?: string) => dash ? dashStyles[dash] : undefined;

export function ExcelSeriesMarker({ position, series, color }: { position: XY; series: ExcelChartSeries; color: string }) {
  const size = Math.max(2, Math.min(40, series.markerSize ?? 6)) / 2;
  const { x, y } = position;
  const fill = series.markerFill ?? color;
  const stroke = series.markerLine ?? color;
  switch (series.marker) {
    case 'none': return null;
    case 'diamond': return <path d={`M${x},${y - size}l${size},${size}l${-size},${size}l${-size},${-size}Z`} fill={fill} stroke={stroke}/>;
    case 'triangle': return <path d={`M${x},${y - size}l${size},${size * 2}h${-size * 2}Z`} fill={fill} stroke={stroke}/>;
    case 'square': return <rect x={x - size} y={y - size} width={2 * size} height={2 * size} fill={fill} stroke={stroke}/>;
    case 'dot': return <circle cx={x} cy={y} r={Math.max(1, size / 2)} fill={fill}/>;
    case 'dash': return <path d={`M${x - size},${y}h${2 * size}`} fill="none" stroke={stroke}/>;
    case 'x': return <path d={`M${x - size},${y - size}l${2 * size},${2 * size}M${x - size},${y + size}l${2 * size},${-2 * size}`} fill="none" stroke={stroke}/>;
    case 'plus': return <path d={`M${x - size},${y}h${2 * size}M${x},${y - size}v${2 * size}`} fill="none" stroke={stroke}/>;
    case 'star': return <path d={`M${x - size},${y - size}l${2 * size},${2 * size}M${x - size},${y + size}l${2 * size},${-2 * size}M${x},${y - size}v${2 * size}`} fill="none" stroke={stroke}/>;
    default: return <circle cx={x} cy={y} r={size} fill={fill} stroke={stroke}/>;
  }
}

function linePath(points: XY[], smooth: boolean) {
  const first = points[0];
  if (!first) return '';
  let path = `M${first.x},${first.y}`;
  for (let i = 1; i < points.length; i++) {
    const left = points[i - 1];
    const right = points[i];
    if (!smooth) {
      path += `L${right.x},${right.y}`;
      continue;
    }
    const before = points[i - 2] ?? left;
    const after = points[i + 1] ?? right;
    path += `C${left.x + (right.x - before.x) / 6},${left.y + (right.y - before.y) / 6} ` +
      `${right.x - (after.x - left.x) / 6},${right.y - (after.y - left.y) / 6} ${right.x},${right.y}`;
  }
  return path;
}

function legendlessLabel(text: string, position: XY, color: string | undefined, anchor: 'start' | 'middle' | 'end') {
  const lines = text.split('\n').slice(0, 6);
  return <text className="excel-chart-data-label" x={position.x} y={position.y} fill={color} textAnchor={anchor}>
    {lines.map((line, index) => <tspan key={index} x={position.x} dy={index === 0 ? 0 : '1.1em'}>{line}</tspan>)}
  </text>;
}

export function ExcelChartDataLabel({ point, position, direction, keyColor }: {
  point: ExcelChartPoint; position: XY; direction?: XY; keyColor?: string;
}) {
  if (point.label == null && !point.labelLegendKey) return null;
  const offset = 6;
  let x = position.x;
  let y = position.y;
  let anchor: 'start' | 'middle' | 'end' = 'middle';
  switch (point.labelPosition) {
    case 'ctr': y += 3; break;
    case 'b': y += 13; break;
    case 'l': x -= offset; y += 3; anchor = 'end'; break;
    case 'r': x += offset; y += 3; anchor = 'start'; break;
    case 't': y -= offset; break;
    default: {
      const sign = point.labelPosition === 'inEnd' ? -1 : 1;
      x += (direction?.x ?? 0) * offset * sign;
      y += (direction?.y ?? -1) * offset * sign;
      if (direction?.x) {
        y += 3;
        anchor = direction.x * sign < 0 ? 'end' : 'start';
      }
    }
  }
  const keyWidth = point.labelLegendKey && keyColor ? 8 : 0;
  const estimatedWidth = (point.label?.split('\n')[0].length ?? 0) * 5.5;
  const keyX = x - (anchor === 'end' ? estimatedWidth : anchor === 'middle' ? estimatedWidth / 2 : 0) - keyWidth;
  return <>{keyWidth > 0 && <rect x={keyX} y={y - 7} width={6} height={6} fill={keyColor}/>}
    {point.label != null && legendlessLabel(point.label, { x, y }, point.labelColor, anchor)}</>;
}

function axisTicks({ axis, scale, plot, horizontal, category, position, date, percent, date1904, crossing }: {
  axis?: ExcelChartAxis; scale: Scale; plot: Plot; horizontal: boolean; category?: boolean; position: string;
  date?: boolean; percent?: boolean; date1904: boolean; crossing?: number;
}) {
  if (axis?.visible === false) return null;
  const right = plot.left + plot.width;
  const bottom = plot.top + plot.height;
  const high = position === 't' || position === 'r';
  const y = crossing ?? (high ? plot.top : bottom);
  const x = crossing ?? (high ? right : plot.left);
  const labelHigh = axis?.labelPosition === 'high' || axis?.labelPosition !== 'low' && high;
  const yEdge = axis?.labelPosition === 'high' ? plot.top : axis?.labelPosition === 'low' ? bottom : y;
  const xEdge = axis?.labelPosition === 'high' ? right : axis?.labelPosition === 'low' ? plot.left : x;
  const skip = axis?.tickSkip ?? (!category || scale.ticks.length < 2 ? 1 : Math.max(1,
    Math.ceil(scale.ticks.length / Math.max(1, Math.floor((horizontal ? plot.width / 53 : plot.height / 16))))));
  const format = axis?.format ?? (date ? 'm/d/yy' : percent ? '0%' : undefined);
  const line = axis?.axisColor ?? '#7b8493';
  return <g data-chart-axis={axis?.id} data-chart-axis-kind={axis?.kind} data-chart-axis-position={position}>
    {horizontal ? <line x1={plot.left} x2={right} y1={y} y2={y} stroke={line}/>
      : <line x1={x} x2={x} y1={plot.top} y2={bottom} stroke={line}/>}
    {scale.ticks.map(({ value, text }, index) => {
      const ratio = scale.project(value);
      if (!Number.isFinite(ratio) || ratio < -1e-6 || ratio > 1 + 1e-6 || (category && index % skip !== 0)) return null;
      const offset = horizontal ? plot.left + ratio * plot.width : bottom - ratio * plot.height;
      const label = text ?? formatChartTick(value, format, date1904);
      const displayed = label.length > (horizontal ? 21 : 16) ? label.slice(0, horizontal ? 20 : 15) + '…' : label;
      return <g key={index} data-chart-tick={value}>
        {axis?.grid && (horizontal ? <line className="excel-chart-gridline" x1={offset} x2={offset} y1={plot.top} y2={bottom}/>
          : <line className="excel-chart-gridline" y1={offset} y2={offset} x1={plot.left} x2={right}/>)}
        {axis?.labels !== false && label && <text className="excel-chart-tick" x={horizontal ? offset : xEdge + (labelHigh ? 6 : -6)}
          y={horizontal ? yEdge + (labelHigh ? -5 : 13) : offset + 3}
          textAnchor={horizontal ? 'middle' : labelHigh ? 'start' : 'end'}>{displayed}{displayed !== label && <title>{label}</title>}</text>}
      </g>;
    })}
    {axis?.title && <text className="excel-chart-axis-title" textAnchor="middle"
      transform={horizontal ? `translate(${plot.left + plot.width / 2} ${high ? plot.top - 23 : bottom + 32})` :
        `translate(${high ? right + 49 : plot.left - 49} ${plot.top + plot.height / 2}) rotate(${high ? 90 : -90})`}>{axis.title}</text>}
  </g>;
}

function chartGroups(chart: ExcelChart, plot: Plot): Positioned[] {
  const groups = chart.groups!.map(source => {
    const { category, value } = axesFor(source, chart.axes ?? []);
    return { source, category, value, data: intervals(chart, source),
      bars: source.kind === 'column' || source.kind === 'bar', horizontal: source.kind === 'bar',
      xy: source.kind === 'scatter' || source.kind === 'bubble', shares: source.grouping === 'percentStacked' };
  });
  const formatted = new Map<number | undefined, Scale>();
  const categories = new Map<number | undefined, Scale>();
  for (const group of groups) {
    if (!formatted.has(group.value?.id)) {
      const related = groups.filter(candidate => candidate.value?.id === group.value?.id);
      const values = related.flatMap(candidate => candidate.data.flatMap(series => series.flatMap(({ interval }) =>
        candidate.source.grouping === 'stacked' || candidate.shares ? [interval.start, interval.end] : [interval.end])));
      formatted.set(group.value?.id, numberScale(values, group.value, related.some(item => item.bars || item.source.kind === 'area'),
        related.every(item => item.shares), Math.max(2, Math.min(8, (group.horizontal ? plot.width : plot.height) / 28)),
        related.some(item => item.source.kind === 'bubble') ? .2 : 0));
    }
    if (!categories.has(group.category?.id)) {
      const related = groups.filter(candidate => candidate.category?.id === group.category?.id);
      const series = related.flatMap(entry => entry.source.series);
      const values = series.flatMap(entry => entry.points.filter(point => !point.hidden).map(point =>
        group.xy ? point.x ?? NaN : point.categoryValue ?? NaN));
      const category = group.category;
      const scale = group.xy ? numberScale(values, category, false, false, 5, group.source.kind === 'bubble' ? .2 : 0)
        : category?.kind === 'dateAx' && values.some(Number.isFinite)
        ? dateScale(values, category, chart.date1904 === true)
        : categoryScale({ ...group.source, series }, category, related.some(item => item.bars) || related.some(item => item.value?.between));
      categories.set(category?.id, scale);
    }
  }
  return groups.map(group => ({ ...group, categories: categories.get(group.category?.id)!, numbers: formatted.get(group.value?.id)! }));
}

function pointPosition(group: Positioned, plot: Plot, point: ExcelChartPoint, value: number): XY | null {
  const category = group.xy ? point.x : group.category?.kind === 'dateAx' ? point.categoryValue ?? point.index : point.index;
  if (category == null || !group.categories.accepts(category) || !group.numbers.accepts(value)) return null;
  const a = group.categories.project(category);
  const b = group.numbers.project(value);
  // Plot clipping handles values slightly outside explicit limits.
  const limit = (ratio: number) => Math.max(-20, Math.min(21, ratio));
  return group.horizontal ? { x: plot.left + limit(b) * plot.width, y: plot.top + (1 - limit(a)) * plot.height }
    : { x: plot.left + limit(a) * plot.width, y: plot.top + (1 - limit(b)) * plot.height };
}

function visiblePoint(point: XY, plot: Plot) {
  return point.x >= plot.left - 1 && point.x <= plot.left + plot.width + 1 && point.y >= plot.top - 1 && point.y <= plot.top + plot.height + 1;
}

function barSeries(chart: ExcelChart, group: Positioned, series: ExcelChartSeries, index: number, plot: Plot, clip: string) {
  const categories = group.categories.ticks.length;
  const band = (group.horizontal ? plot.height : plot.width) / Math.max(categories, 1);
  const count = group.source.series.length;
  const stacked = group.source.grouping === 'stacked' || group.shares;
  const overlap = stacked ? 1 : Math.max(-1, Math.min(1, (group.source.overlap ?? 0) / 100));
  const width = band / (1 + Math.max(0, Math.min(5, (group.source.gap ?? 150) / 100)) + (count - 1) * (1 - overlap));
  const offset = width * (index - (count - 1) / 2) * (1 - overlap);
  const baseline = axisBaseline(group.numbers, group.category);
  return group.data[index].map(({ point, interval }) => {
    const end = pointPosition(group, plot, point, interval.end);
    const start = pointPosition(group, plot, point, stacked && group.numbers.accepts(interval.start) ? interval.start : baseline);
    if (!end || !start) return null;
    const color = point.color ?? series.color;
    const middle = (group.horizontal ? end.y : end.x) + offset;
    const direction = group.horizontal ? { x: end.x < start.x ? -1 : 1, y: 0 } : { x: 0, y: end.y < start.y ? -1 : 1 };
    const margin = group.horizontal ? { width: Math.abs(end.x - start.x), height: width, x: Math.min(end.x, start.x), y: middle - width / 2 }
      : { width, height: Math.abs(end.y - start.y), x: middle - width / 2, y: Math.min(end.y, start.y) };
    const labelValue = point.labelPosition === 'ctr' ? { x: (end.x + start.x) / 2, y: (end.y + start.y) / 2 } :
      point.labelPosition === 'inBase' ? start : end;
    const label = group.horizontal ? { x: labelValue.x, y: middle } : { x: middle, y: labelValue.y };
    const labelDirection = point.labelPosition === 'inBase' ? { x: direction.x === 0 ? 0 : -direction.x, y: -direction.y } : direction;
    return <g key={point.index} data-chart-point={point.index}>
      <rect {...margin} fill={color} stroke={series.lineColor} strokeWidth={series.lineWidth ?? 1} clipPath={clip}>
        <title>{pointLabel(chart, point, series.name)}</title>
      </rect>
      {visiblePoint(label, plot) && <ExcelChartDataLabel point={point} position={label} direction={labelDirection} keyColor={color}/>}
    </g>;
  });
}

function pathSeries(chart: ExcelChart, group: Positioned, series: ExcelChartSeries, index: number, plot: Plot, clip: string) {
  const area = group.source.kind === 'area';
  const scatter = group.source.kind === 'scatter';
  const smooth = series.smooth || group.source.variant?.startsWith('smooth') === true;
  const connected = !scatter || ['line', 'lineMarker', 'smooth', 'smoothMarker'].includes(group.source.variant ?? '');
  const showMarker = series.marker ? series.marker !== 'none' : scatter && (!connected || group.source.variant?.endsWith('Marker'));
  const baseline = axisBaseline(group.numbers, group.category);
  const segments: { point: ExcelChartPoint; top: XY; bottom: XY }[][] = [[]];
  for (const { point, interval } of group.data[index]) {
    const top = pointPosition(group, plot, point, interval.end);
    const bottom = pointPosition(group, plot, point, group.numbers.accepts(interval.start) ? interval.start : baseline);
    if (top && bottom) segments.at(-1)!.push({ point, top, bottom });
    else if (segments.at(-1)!.length) segments.push([]);
  }
  const line = series.lineColor ?? series.color;
  return segments.map((segment, key) => {
    if (segment.length === 0) return null;
    const path = linePath(segment.map(point => point.top), smooth);
    const boundary = area ? linePath(segment.slice().reverse().map(point => point.bottom), false).replace(/^M/, 'L') + 'Z' : '';
    return <g key={key}>
      {(connected || scatter && series.lineColor != null) && <path d={path + boundary} fill={area ? series.color : 'none'}
        stroke={area ? series.lineColor ?? 'none' : line} strokeDasharray={chartDash(series.dash)} strokeWidth={series.lineWidth ?? 2} clipPath={clip}/>}
      {segment.map(({ point, top }) => (showMarker || point.label != null || point.labelLegendKey) && visiblePoint(top, plot) && <g key={point.index} data-chart-point={point.index}>
        {showMarker && <ExcelSeriesMarker position={top} series={series} color={point.color ?? series.color}/>}
        <ExcelChartDataLabel point={point} position={top} keyColor={point.color ?? series.color}/>
        <title>{pointLabel(chart, point, series.name)}</title>
      </g>)}
    </g>;
  });
}

function bubbleSeries(chart: ExcelChart, group: Positioned, series: ExcelChartSeries, index: number, plot: Plot, clip: string) {
  const max = Math.max(1, ...group.source.series.flatMap(item => item.points.map(point => point.hidden ? 0 : Math.abs(point.size ?? 0))));
  const radius = Math.min(plot.width, plot.height) / 8;
  return group.data[index].map(({ point, interval }) => {
    const position = pointPosition(group, plot, point, interval.end);
    if (!position || point.size == null || point.size === 0 || point.size < 0 && !group.source.showNegativeBubbles) return null;
    const size = Math.abs(point.size) / max;
    const widthScale = group.source.bubbleSizeRepresents === 'w' || group.source.bubbleSizeRepresents === 'width';
    const r = (widthScale ? size : Math.sqrt(size)) * radius * (Math.max(0, Math.min(300, group.source.bubbleScale ?? 100)) / 100);
    return <g key={point.index} data-chart-point={point.index}>
      <circle cx={position.x} cy={position.y} r={r} fill={point.color ?? series.color} stroke={series.lineColor} strokeWidth={series.lineWidth} clipPath={clip}>
        <title>{`${pointLabel(chart, point, series.name)} · ${formatChartTick(point.size)}`}</title>
      </circle>
      {visiblePoint(position, plot) && <ExcelChartDataLabel point={point} position={position} keyColor={point.color ?? series.color}/>}
    </g>;
  });
}

export function ExcelChartCartesian({ chart, plot, clip }: { chart: ExcelChart; plot: Plot; clip: string }) {
  const groups = chartGroups(chart, plot);
  const clipPath = `url(#${clip})`;
  const drawn = new Set<number | string>();
  const axes: ReactNode[] = [];
  for (const group of groups) {
    const { category, value, horizontal, xy, shares } = group;
    const date = category?.kind === 'dateAx';
    if (!drawn.has(category?.id ?? 'default-category')) {
      drawn.add(category?.id ?? 'default-category');
      const position = horizontal ? category?.position === 'r' ? 'r' : 'l' : category?.position === 't' ? 't' : 'b';
      const crossing = category?.crossesAt != null ? group.numbers.project(axisBaseline(group.numbers, category)) : null;
      const pixel = crossing != null ? horizontal ? plot.left + crossing * plot.width : plot.top + (1 - crossing) * plot.height : undefined;
      axes.push(<g key={'category:' + category?.id}>{axisTicks({ axis: category, scale: group.categories, plot,
        horizontal: !horizontal, category: !xy && !date, date, position, date1904: chart.date1904 === true, crossing: pixel })}</g>);
    }
    if (!drawn.has(value?.id ?? 'default-value')) {
      drawn.add(value?.id ?? 'default-value');
      const position = horizontal ? value?.position === 't' || value?.crosses === 'max' ? 't' : 'b'
        : value?.position === 'r' || value?.crosses === 'max' ? 'r' : 'l';
      axes.push(<g key={'value:' + value?.id}>{axisTicks({ axis: value, scale: group.numbers, plot, horizontal,
        position, percent: shares, date1904: chart.date1904 === true })}</g>);
    }
  }
  return <>
    {axes}
    {groups.map((group, layer) => <g key={layer} data-chart-group={group.source.kind} data-chart-grouping={group.source.grouping}>
      {group.source.series.map((series, index) => <g key={index} data-chart-series={series.index} aria-label={series.name}>
        <title>{series.name}</title>
        {group.bars ? barSeries(chart, group, series, index, plot, clipPath) : group.source.kind === 'bubble' ? bubbleSeries(chart, group, series, index, plot, clipPath)
          : pathSeries(chart, group, series, index, plot, clipPath)}
      </g>)}
    </g>)}
  </>;
}
