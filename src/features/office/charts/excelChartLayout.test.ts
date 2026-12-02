import { describe, expect, it } from 'vitest';
import { axesFor, categoryScale, chartLegend, dateScale, formatChartTick, numberScale } from './excelChartLayout';
import type { ExcelChart, ExcelChartAxis, ExcelChartGroup, ExcelChartPoint, ExcelChartSeries } from './excelChartTypes';

const axis = (overrides: Partial<ExcelChartAxis> = {}): ExcelChartAxis => ({
  id: 1, kind: 'valAx', position: 'l', visible: true, reverse: false, labels: true, grid: true, between: false, ...overrides,
});
const point = (index: number, category: string, hidden = false): ExcelChartPoint => ({ index, category, hidden });
const series = (index: number, order: number, points: ExcelChartPoint[]): ExcelChartSeries => ({
  index, order, points, name: 'Series ' + index, color: '#223344', smooth: false,
});
const group = (kind: ExcelChartGroup['kind'], entries: ExcelChartSeries[]): ExcelChartGroup => ({ kind, series: entries, axes: [1, 2], grouping: 'standard' });

describe('workbook chart view', () => {
  it('applies stored numeric bounds, ticks and reversed coordinates', () => {
    const scale = numberScale([10, 25, 75, 180], axis({ minimum: 0, maximum: 200, unit: 50, reverse: true }));
    expect(scale.ticks.map(tick => tick.value)).toEqual([0, 50, 100, 150, 200]);
    expect(scale.project(10)).toBeCloseTo(.95);
    expect(scale.project(75)).toBeCloseTo(.625);
  });

  it('uses genuine x values and uses multiplication for a logarithmic axis', () => {
    const x = axis({ id: 2, position: 'b' });
    const y = axis({ id: 1, position: 'l' });
    expect(axesFor(group('scatter', []), [y, x])).toEqual({ category: x, value: y });
    const scale = numberScale([1, 50, 1000], axis({ logBase: 10 }));
    expect(scale.ticks.map(tick => tick.value)).toEqual([1, 10, 100, 1000]);
    expect(scale.accepts(0)).toBe(false);
    expect(scale.project(10)).toBeCloseTo(1 / 3);
  });

  it('renumbers neighboring plotted categories when a row is hidden', () => {
    const data = group('column', [series(0, 0, [point(0, 'Q1'), point(1, 'Q2', true), point(2, 'Q3')])]);
    const scale = categoryScale(data, axis(), true);
    expect(scale.ticks).toEqual([{ value: 0, text: 'Q1' }, { value: 2, text: 'Q3' }]);
    expect(scale.project(2)).toBeCloseTo(.75);
  });

  it('uses point legend entries for pies and series order for combinations', () => {
    const chart: ExcelChart = { id: 'test', name: 'test', legend: { position: 'r', excluded: [1], overlay: false },
      groups: [group('pie', [series(0, 0, [{ ...point(0, 'Q1'), color: '#123456' }, point(1, 'Q2'), point(2, 'Q3', true)])])] };
    expect(chartLegend(chart).map(entry => [entry.text, entry.color])).toEqual([['Q1', '#123456']]);
    chart.groups = [group('column', [series(0, 2, [])]), group('line', [series(5, 1, []), series(1, 0, [])])];
    expect(chartLegend(chart).map(entry => entry.index)).toEqual([5, 0]);
  });

  it('marks explicit Excel dates by calendar months and formats tick text', () => {
    const range = dateScale([0, 60, 91], axis({ kind: 'dateAx', timeUnit: 'months', unit: 1 }), true);
    expect(range.ticks.map(tick => tick.value)).toEqual([0, 31, 60, 91]);
    expect(formatChartTick(0, 'yyyy"年"m"月"d"日"', true)).toBe('1904年1月1日');
    expect(formatChartTick(.625, '0.0%')).toBe('62.5%');
    expect(formatChartTick(-1234.5, '#,##0.00;(#,##0.00)')).toBe('(1,234.50)');
  });
});
