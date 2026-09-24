/**
 * Wave 54 (MCC audit, advanced #2): instructor annotation overlays for the
 * strip charts. A SIBLING SVG layer mounted over the canvas — the canvas
 * component contract is untouched (StripChart knows nothing about it).
 *
 * Pure mapping (`annotationPointY`) is exported and pinned by unit tests;
 * pointer-driven creation surfaces as an `onAdd` callback so the parent
 * decides where annotations live.
 */
import React from 'react';
import { sampleToY } from './stripMath';

export interface StripAnnotation {
  tMs: number;
  value: number;
  label: string;
}

export interface AnnotationStripSpec {
  id: string;
  rangeMax: number;
  rangeMin: number;
  color: string;
}

/** Y position (CSS px, top-down) for a value inside a plot of `plotH`
 *  px, matching StripChart's own sampleToY mapping. */
export function annotationPointY(
  value: number,
  rangeMax: number,
  rangeMin: number,
  plotH: number
): number {
  return sampleToY(value, { max: rangeMax, min: rangeMin }, plotH);
}

interface StripAnnotationLayerProps {
  strips: ReadonlyArray<AnnotationStripSpec>;
  annotations: ReadonlyArray<{ stripId: string; ann: StripAnnotation }>;
  plotTopPx?: number;
  plotHeightPx: number;
  widthPx: number;
  /** Optional callback — when provided the layer is interactive (click to
   *  place an annotation); when omitted it renders read-only. */
  onAdd?: (stripId: string, tMs: number, value: number) => void;
}

export const StripAnnotationLayer: React.FC<StripAnnotationLayerProps> = ({
  strips,
  annotations,
  plotTopPx = 0,
  plotHeightPx,
  widthPx,
  onAdd,
}) => {
  const handleClick = (e: React.MouseEvent<SVGElement>, spec: AnnotationStripSpec): void => {
    if (!onAdd) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left - 24; // inside the plot area (PAD_L ≈ 24)
    const plotW = Math.max(1, widthPx - 26);
    const frac = Math.max(0, Math.min(1, x / plotW));
    const tMs = Math.round(frac * 120_000 - 110_000); // display-grade: last 120 s window
    const value =
      spec.rangeMin + (1 - frac) * (spec.rangeMax - spec.rangeMin); // upper-left is max
    onAdd(spec.id, tMs, value);
  };

  return (
    <svg
      className="pointer-events-none absolute inset-0 h-full w-full"
      aria-hidden
      data-testid="strip-annotation-layer"
    >
      {strips.map((spec) => (
        <g key={spec.id}>
          {annotations
            .filter((a) => a.stripId === spec.id)
            .map(({ ann }, i) => {
              const y = plotTopPx + annotationPointY(ann.value, spec.rangeMax, spec.rangeMin, plotHeightPx);
              return (
                <g key={i}>
                  <circle cx={24} cy={y} r={3} fill={spec.color} stroke="#0b1220" strokeWidth={1} />
                  <line x1={27} y1={y} x2={widthPx - 2} y2={y} stroke={spec.color} strokeWidth={1} strokeDasharray="2 2" />
                  <text x={31} y={y - 4} fill={spec.color} fontSize={9} fontFamily="ui-monospace, monospace">
                    {ann.label}
                  </text>
                </g>
              );
            })}
          {onAdd && (
            <rect
              x={24}
              y={plotTopPx}
              width={Math.max(1, widthPx - 26)}
              height={plotHeightPx}
              fill="transparent"
              className="pointer-events-auto cursor-crosshair"
              onClick={(e) => handleClick(e, spec)}
            />
          )}
        </g>
      ))}
    </svg>
  );
};