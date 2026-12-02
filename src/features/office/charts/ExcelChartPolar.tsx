import { chartDash, ExcelChartDataLabel, ExcelSeriesMarker } from './ExcelChartCartesian';
import { axesFor, formatChartTick, numberScale, pointLabel, type Plot } from './excelChartLayout';
import type { ExcelChart, ExcelChartGroup } from './excelChartTypes';

const circle = Math.PI * 2;
const position = (x: number, y: number, radius: number, angle: number) => ({ x: x + Math.sin(angle) * radius, y: y - Math.cos(angle) * radius });
const pair = ({ x, y }: ReturnType<typeof position>) => `${x},${y}`;

function wedge(cx: number, cy: number, inner: number, outer: number, start: number, sweep: number) {
  const end = start + Math.min(circle - 1e-7, sweep);
  const big = sweep > Math.PI ? 1 : 0;
  const edge = `M${pair(position(cx, cy, outer, start))}A${outer},${outer} 0 ${big} 1 ${pair(position(cx, cy, outer, end))}`;
  return edge + (inner > 0 ? `L${pair(position(cx, cy, inner, end))}A${inner},${inner} 0 ${big} 0 ${pair(position(cx, cy, inner, start))}Z`
    : `L${cx},${cy}Z`);
}

export function ExcelChartPie({ chart, group, plot }: { chart: ExcelChart; group: ExcelChartGroup; plot: Plot }) {
  const doughnut = group.kind === 'doughnut';
  const series = doughnut ? group.series : group.series.slice(0, 1);
  const cx = plot.left + plot.width / 2;
  const cy = plot.top + plot.height / 2;
  const radius = Math.max(8, Math.min(plot.width, plot.height) / 2 - 17);
  const hole = doughnut ? radius * (Math.max(10, Math.min(90, group.holeSize ?? 50)) / 100) : 0;
  const width = (radius - hole) / Math.max(1, series.length);
  const initialAngle = (group.firstSliceAngle ?? 0) * Math.PI / 180;
  return <g data-chart-group={group.kind}>
    {series.map((item, ring) => {
      const points = item.points.filter(point => !point.hidden && point.value != null && point.value !== 0);
      const max = Math.max(1, ...points.map(point => Math.abs(point.value!)));
      const sum = points.reduce((total, point) => total + Math.abs(point.value!) / max, 0);
      const inner = hole + ring * width;
      const outer = inner + width;
      let angle = initialAngle;
      return <g key={ring} data-chart-series={item.index} aria-label={item.name}>
        {points.map(point => {
          const sweep = (Math.abs(point.value!) / max) / sum * circle;
          const middle = angle + sweep / 2;
          const explode = Math.min(100, Math.max(0, point.explosion ?? 0)) * radius / 100;
          const offset = position(cx, cy, explode, middle);
          const shape = wedge(offset.x, offset.y, inner, outer, angle, sweep);
          angle += sweep;
          const outside = point.labelPosition === 'outEnd' || point.labelPosition === 'bestFit' && sweep < .35;
          const labelRadius = outside ? outer + 5 : point.labelPosition === 'inEnd' ? outer - 9 : inner + width * .56;
          const label = position(offset.x, offset.y, labelRadius, middle);
          const direction = outside ? { x: Math.sign(Math.sin(middle)), y: 0 } : undefined;
          return <g key={point.index} data-chart-point={point.index}>
            <path d={shape} fill={point.color ?? item.color} stroke={item.lineColor ?? '#fff'} strokeWidth={item.lineWidth ?? 1}>
              <title>{pointLabel(chart, point, item.name)}</title>
            </path>
            <ExcelChartDataLabel point={outside ? point : { ...point, labelPosition: 'ctr' }} position={label} direction={direction} keyColor={point.color ?? item.color}/>
          </g>;
        })}
      </g>;
    })}
  </g>;
}

export function ExcelChartRadar({ chart, group, plot }: { chart: ExcelChart; group: ExcelChartGroup; plot: Plot }) {
  const { category, value: axis } = axesFor(group, chart.axes ?? []);
  const categoryPoints = new Map<number, string>();
  for (const series of group.series) for (const point of series.points) if (!point.hidden && !categoryPoints.has(point.index))
    categoryPoints.set(point.index, point.category ?? String(point.index + 1));
  const indices = [...categoryPoints.keys()].sort((a, b) => a - b);
  const cx = plot.left + plot.width / 2;
  const cy = plot.top + plot.height / 2;
  const radius = Math.max(8, Math.min(plot.width - 60, plot.height - 34) / 2);
  const values = group.series.flatMap(item => item.points.filter(point => !point.hidden && point.value != null).map(point => point.value!));
  const scale = numberScale(values, axis, true);
  const angle = (order: number) => order * circle / Math.max(1, indices.length) * (category?.reverse ? -1 : 1);
  return <g data-chart-group="radar">
    {scale.ticks.map(({ value }, i) => {
      const length = scale.project(value) * radius;
      if (length < 0 || length > radius + .1) return null;
      return <g key={i}>
        {axis?.grid && <polygon className="excel-chart-gridline" fill="none" points={indices.map((_, order) => pair(position(cx, cy, length, angle(order)))).join(' ')}/>}
        {axis?.visible !== false && axis?.labels !== false && <text className="excel-chart-tick" x={cx + 5} y={cy - length - 3}>{formatChartTick(value, axis?.format)}</text>}
      </g>;
    })}
    {indices.map((index, order) => {
      const direction = angle(order);
      const tip = position(cx, cy, radius, direction);
      const label = position(cx, cy, radius + 10, direction);
      const alignment = Math.sin(direction) < -.25 ? 'end' : Math.sin(direction) > .25 ? 'start' : 'middle';
      const text = categoryPoints.get(index)!;
      return <g key={index}>
        <line className="excel-chart-gridline" x1={cx} x2={tip.x} y1={cy} y2={tip.y}/>
        {category?.visible !== false && category?.labels !== false && order % (category?.tickSkip ?? 1) === 0 &&
          <text className="excel-chart-tick" x={label.x} y={label.y + 3} textAnchor={alignment}>{text}</text>}
      </g>;
    })}
    {group.series.map((series, order) => {
      const lookup = new Map(series.points.filter(point => !point.hidden).map(point => [point.index, point]));
      const observations = indices.flatMap((index, i) => {
        const point = lookup.get(index);
        const value = point?.value ?? (chart.blanks === 'zero' ? 0 : NaN);
        if (!point || !scale.accepts(value)) return [];
        return [{ point, plot: position(cx, cy, Math.max(0, Math.min(1, scale.project(value))) * radius, angle(i)) }];
      });
      const filled = group.variant === 'filled';
      return <g key={order} data-chart-series={series.index} aria-label={series.name}>
        <polygon points={observations.map(item => pair(item.plot)).join(' ')} fill={filled ? series.color : 'none'}
          fillOpacity={filled ? .65 : 1} stroke={series.lineColor ?? series.color} strokeWidth={series.lineWidth ?? 2}
          strokeDasharray={chartDash(series.dash)}/>
        {observations.map(({ point, plot: marker }) => <g key={point.index} data-chart-point={point.index}>
          {(group.variant === 'marker' || series.marker) && <ExcelSeriesMarker series={series} position={marker} color={point.color ?? series.color}/>}
          <ExcelChartDataLabel point={point} position={marker} keyColor={point.color ?? series.color}/>
          <title>{pointLabel(chart, point, series.name)}</title>
        </g>)}
      </g>;
    })}
  </g>;
}
