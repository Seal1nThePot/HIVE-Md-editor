import type { ExcelChart, ExcelChartAxis, ExcelChartGroup, ExcelChartPoint } from './excelChartTypes';

export type Plot = { left: number; top: number; width: number; height: number };
export type LegendEntry = { index: number; text: string; color: string; line?: boolean; dash?: string; marker?: string };
type Tick = { value: number; text?: string };
export type Scale = { min: number; max: number; project: (value: number) => number; accepts: (value: number) => boolean; ticks: Tick[] };

export function chartLegend(chart: ExcelChart): LegendEntry[] {
  if (!chart.legend || !chart.groups?.length) return [];
  const { excluded } = chart.legend;
  const group = chart.groups[0];
  if (group.kind === 'pie' || group.kind === 'doughnut') {
    const series = group.series[0];
    return series?.points.filter(point => !point.hidden && !excluded.includes(point.index)).map(point => ({
      index: point.index, text: point.category ?? String(point.index + 1), color: point.color ?? series.color,
    })) ?? [];
  }
  return chart.groups.flatMap(group => group.series.map(series => ({ index: series.index, order: series.order,
    text: series.name, color: series.lineColor === 'none' ? series.color : series.lineColor ?? series.color,
    line: group.kind === 'line' || group.kind === 'scatter', dash: series.dash, marker: series.marker,
  }))).sort((a, b) => a.order - b.order).filter(series => !excluded.includes(series.index));
}

export function axesFor(group: ExcelChartGroup, axes: ExcelChartAxis[]) {
  const related = group.axes.map(id => axes.find(axis => axis.id === id)).filter(axis => axis != null);
  if (group.kind === 'scatter' || group.kind === 'bubble') {
    const x = related.find(axis => axis.position === 'b' || axis.position === 't') ?? related[0];
    return { category: x, value: related.find(axis => axis !== x) };
  }
  return { category: related.find(axis => axis.kind !== 'valAx'), value: related.find(axis => axis.kind === 'valAx') };
}

export function niceStep(rough: number): number {
  if (!Number.isFinite(rough) || rough <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(rough));
  return (power || rough) * ([1, 2, 2.5, 5, 10].find(size => size >= rough / power) ?? 1);
}

export function numberScale(values: number[], axis?: ExcelChartAxis, includeZero = false, percent = false, preferredCount = 5, padding = 0): Scale {
  const logBase = axis?.logBase != null && axis.logBase >= 2 && axis.logBase <= 1000 ? axis.logBase : undefined;
  const log = (value: number) => logBase ? Math.log(value) / Math.log(logBase) : value;
  const power = (value: number) => logBase ? logBase ** value : value;
  const accepts = (value: number) => Number.isFinite(value) && (!logBase || value > 0);
  const mapped = values.filter(accepts).map(log);
  let low = mapped.length ? Math.min(...mapped) : 0;
  let high = mapped.length ? Math.max(...mapped) : 1;
  if (!logBase && (includeZero || percent || low > 0 && low < (high - low) / 3 || high < 0 && -high < (high - low) / 3)) {
    low = Math.min(0, low);
    high = Math.max(0, high);
  }
  if (percent) {
    if (high > 0) high = 1;
    if (low < 0) low = -1;
  }
  if (high <= low) {
    const spread = logBase ? 1 : Math.max(Math.abs(high) * .2, Number.MIN_VALUE) || 1;
    low -= high === 0 ? 0 : spread;
    high += high === 0 ? 1 : spread;
  }
  if (padding > 0) {
    const margin = (high * padding) - (low * padding);
    if (Number.isFinite(margin)) {
      if (Number.isFinite(low - margin)) low -= margin;
      if (Number.isFinite(high + margin)) high += margin;
    }
  }
  const unit = logBase ? 1 : axis?.unit != null && axis.unit > 0 ? axis.unit : niceStep((high / preferredCount) - (low / preferredCount));
  const bound = (explicit: number | undefined, estimated: number) => explicit != null && accepts(explicit) ? log(explicit) : estimated;
  let min = bound(axis?.minimum, Math.floor(low / unit) * unit);
  let max = bound(axis?.maximum, Math.ceil(high / unit) * unit);
  if (!Number.isFinite(min)) min = low;
  if (!Number.isFinite(max)) max = high;
  if (max <= min) max = min + unit;
  if (!Number.isFinite(max) || max <= min) [min, max] = [0, 1];
  const range = max / 2 - min / 2;
  const project = (value: number) => {
    const ratio = (log(value) / 2 - min / 2) / range;
    return axis?.reverse ? 1 - ratio : ratio;
  };
  const estimatedCount = Math.ceil((max / unit - min / unit));
  const interval = estimatedCount > 25 ? Math.ceil(estimatedCount / 25) * unit : unit;
  const ticks: Tick[] = [];
  if (Number.isFinite(interval) && interval > 0) {
    const first = axis?.minimum != null ? min : Math.ceil(min / interval - 1e-9) * interval;
    for (let i = 0; i <= 25; i++) {
      const value = first + i * interval;
      if (!Number.isFinite(value) || value > max + interval * 1e-8) break;
      ticks.push({ value: Number(power(value).toPrecision(12)) });
    }
  }
  return { min: power(min), max: power(max), project, ticks, accepts };
}

export function categoryScale(group: ExcelChartGroup, axis: ExcelChartAxis | undefined, interval: boolean): Scale {
  const points = group.series.find(series => series.points.length)?.points ?? [];
  const tracked = new Map<number, ExcelChartPoint>();
  for (const series of group.series) for (const point of series.points) {
    if (!point.hidden && !tracked.has(point.index)) tracked.set(point.index, point);
  }
  const indices = [...tracked.keys()].sort((a, b) => a - b);
  const bounds = new Map(indices.map((index, position) => [index, position]));
  const denominator = interval ? Math.max(1, indices.length) : Math.max(1, indices.length - 1);
  return { min: indices[0] ?? 0, max: indices.at(-1) ?? 0, accepts: value => bounds.has(value),
    ticks: indices.map(value => ({ value, text: points[value]?.category ?? tracked.get(value)?.category ?? '' })),
    project: value => {
      const ratio = indices.length === 1 ? .5 : ((bounds.get(value) ?? 0) + (interval ? .5 : 0)) / denominator;
      return axis?.reverse ? 1 - ratio : ratio;
    },
  };
}

function chartDate(number: number, date1904: boolean): Date | null {
  const epoch = Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 31);
  const value = new Date(epoch + (number - Number(!date1904 && number >= 60)) * 86_400_000);
  return Number.isFinite(value.valueOf()) ? value : null;
}

export function dateScale(values: number[], axis: ExcelChartAxis, date1904: boolean): Scale {
  const comparable = values.filter(value => chartDate(value, date1904) != null);
  if (!comparable.length) return numberScale(values, axis);
  const min = axis.minimum ?? Math.min(...comparable);
  const max = axis.maximum ?? Math.max(...comparable);
  const span = Math.max(1, max - min);
  const unit = axis.timeUnit ?? (span > 730 ? 'years' : span > 60 ? 'months' : 'days');
  const step = Math.max(1, Math.floor(axis.unit ?? niceStep(span / (unit === 'years' ? 365 : unit === 'months' ? 30 : 1) / 5)));
  const date = chartDate(min, date1904);
  const ticks: Tick[] = [];
  if (date) for (let index = 0; index < 25; index++) {
    const tick = new Date(date);
    if (unit === 'years') tick.setUTCFullYear(date.getUTCFullYear() + index * step);
    else if (unit === 'months') tick.setUTCMonth(date.getUTCMonth() + index * step);
    else tick.setUTCDate(date.getUTCDate() + index * step);
    const value = min + (tick.valueOf() - date.valueOf()) / 86_400_000;
    if (!Number.isFinite(value) || value > max) break;
    ticks.push({ value });
  }
  return { min, max, ticks, accepts: Number.isFinite, project: value => max === min ? .5 : axis.reverse ? (max - value) / span : (value - min) / span };
}

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatChartTick(value: number, format?: string, date1904 = false): string {
  if (!Number.isFinite(value)) return '';
  const sections = format?.split(';') ?? [];
  const match = (value < 0 ? sections[1] : value === 0 ? sections[2] : undefined) ?? sections[0] ?? '';
  if (/[yd]/i.test(match) || /^m{1,4}[-/ ]/.test(match)) {
    const date = chartDate(value, date1904);
    if (date) {
      const year = date.getUTCFullYear();
      const month = date.getUTCMonth() + 1;
      const day = !date1904 && Math.floor(value) === 60 ? 29 : date.getUTCDate();
      const replacements: Record<string, string> = { yyyy: String(year), yy: String(year).slice(-2), mmmm: date.toLocaleString('en', { month: 'long', timeZone: 'UTC' }),
        mmm: months[month - 1], mm: String(month).padStart(2, '0'), m: String(month), dd: String(day).padStart(2, '0'), d: String(day) };
      return match.replace(/"([^"]*)"|yyyy|yy|mmmm|mmm|mm|m|dd|d/gi, (token, literal?: string) => literal ?? replacements[token.toLowerCase()]);
    }
  }
  const number = match.match(/([#0,]+)(?:\.([0#]+))?(?:[Ee][+-]0+)?/);
  if (number && number.index != null) {
    const options = { minimumFractionDigits: Math.min(15, number[2]?.replaceAll('#', '').length ?? 0),
      maximumFractionDigits: Math.min(15, number[2]?.length ?? 0), useGrouping: number[1].includes(',') };
    const absolute = value < 0 && sections.length > 1 ? Math.abs(value) : value;
    const formatter = new Intl.NumberFormat('en-US', options);
    const formatted = /[Ee][+-]0/.test(number[0]) ? absolute.toExponential(options.maximumFractionDigits).replace('e', 'E')
      : formatter.format(absolute * (match.includes('%') ? 100 : 1));
    const literal = (text: string) => text.replace(/"([^"]*)"|\\(.)|\[[^\]]+\]|_.|\*./g, (_, a, b) => a ?? b ?? '');
    return literal(match.slice(0, number.index)) + formatted + literal(match.slice(number.index + number[0].length));
  }
  return String(Number(value.toPrecision(10)));
}

export function pointLabel(chart: ExcelChart, point: ExcelChartPoint, series: string): string {
  const category = point.category ?? (point.x != null ? formatChartTick(point.x) : String(point.index + 1));
  return `${chart.title ?? chart.name} · ${series} · ${category} · ${point.value == null ? '空值' : formatChartTick(point.value)}`;
}
