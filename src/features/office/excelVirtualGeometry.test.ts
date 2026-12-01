import { describe, expect, it } from 'vitest';
import { EXCEL_COLUMNS, EXCEL_ROWS, excelAxis, excelAxisView } from './excelVirtualGeometry';

describe('Excel virtual track geometry', () => {
  it('locates sparse custom and hidden tracks by logical pixels', () => {
    const axis = excelAxis(EXCEL_ROWS, 20, { 309: 65, 310: 84, 800_000: 45 }, [310, 311, 312]);
    expect(axis.offset(310) - axis.offset(309)).toBe(65);
    expect(axis.offset(313)).toBe(axis.offset(310));
    expect(axis.at(axis.offset(310))).toBe(313);
    expect(axis.step(309, 1)).toBe(313);
    expect(axis.step(313, -1)).toBe(309);
    expect(axis.size(800_000)).toBe(45);
    expect(axis.at(axis.total)).toBe(EXCEL_ROWS);
  });

  it('maps maximum native rows into the compact scrollbar with only visible tracks', () => {
    const axis = excelAxis(EXCEL_ROWS, 23, {}, []);
    const initial = excelAxisView(axis, 650, 25, 1, 200, 0);
    const atEnd = excelAxisView(axis, 650, 25, 1, 200, initial.reveal(EXCEL_ROWS));
    expect(initial.extent).toBeLessThan(11_000_000);
    expect(atEnd.tracks[0].index).toBe(1);
    expect(atEnd.tracks.at(-1)?.index).toBe(EXCEL_ROWS);
    expect(atEnd.tracks.length).toBeLessThan(20);
  });

  it('keeps the logical point under the pointer when zoom changes', () => {
    const axis = excelAxis(EXCEL_COLUMNS, 84, { 300: 150 }, [301]);
    const before = excelAxisView(axis, 810, 48, 1, 100, axis.offset(300));
    const afterInitial = excelAxisView(axis, 810, 48, 1, 170, 0);
    const pointer = 400;
    const after = excelAxisView(axis, 810, 48, 1, 170, before.align(afterInitial, pointer));
    const coordinate = (view: typeof before) => view.frozen + view.logical + (pointer - view.bodyOrigin) / view.scale;
    expect(coordinate(after)).toBeCloseTo(coordinate(before), 5);
  });

  it('keeps tracks reachable when an imported frozen pane exceeds the available width', () => {
    const axis = excelAxis(EXCEL_COLUMNS, 84, {}, []);
    const initial = excelAxisView(axis, 500, 48, 35, 100, 0);
    const moved = excelAxisView(axis, 500, 48, 35, 100, initial.reveal(30));
    expect(initial.frozenIndex).toBeLessThan(30);
    expect(moved.tracks.find(track => track.index === 30)?.frozen).toBe(false);
  });
});
