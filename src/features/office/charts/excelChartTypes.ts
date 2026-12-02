export type ExcelChartMarker = { row: number; column: number; x: number; y: number };
type ExcelChartAnchor = { from: ExcelChartMarker; to?: ExcelChartMarker; width?: number; height?: number };
export type ExcelChartKind = 'bar' | 'column' | 'line' | 'area' | 'pie' | 'doughnut' | 'scatter' | 'bubble' | 'radar';
export type ExcelChartAxis = {
  id: number; kind: 'catAx' | 'valAx' | 'dateAx'; position: string; title?: string; minimum?: number; maximum?: number;
  unit?: number; logBase?: number; reverse: boolean; labels: boolean; grid: boolean; visible: boolean; format?: string; tickSkip?: number;
  crossesAt?: number; crosses?: string; between: boolean; timeUnit?: string; labelPosition?: string; axisColor?: string;
};
export type ExcelChartPoint = {
  index: number; category?: string; categoryValue?: number; x?: number; value?: number; size?: number; color?: string;
  label?: string; labelPosition?: string; explosion?: number; hidden: boolean; labelColor?: string; labelLegendKey?: boolean;
};
export type ExcelChartSeries = {
  index: number; order: number; name: string; color: string; lineColor?: string; lineWidth?: number; dash?: string;
  smooth: boolean; marker?: string; markerSize?: number; markerFill?: string; markerLine?: string; points: ExcelChartPoint[]; format?: string;
};
export type ExcelChartGroup = {
  kind: ExcelChartKind; grouping: string; axes: number[]; series: ExcelChartSeries[]; gap?: number;
  overlap?: number; firstSliceAngle?: number; holeSize?: number; variant?: string;
  bubbleScale?: number; bubbleSizeRepresents?: string; showNegativeBubbles?: boolean;
};
export type ExcelChart = {
  id: string; name: string; anchor?: ExcelChartAnchor; title?: string; groups?: ExcelChartGroup[]; axes?: ExcelChartAxis[];
  legend?: { position: string; excluded: number[]; overlay: boolean }; issue?: string; blanks?: 'gap' | 'span' | 'zero';
  background?: string; notices?: string[]; date1904?: boolean;
};
