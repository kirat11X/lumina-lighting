import React, { useEffect, useState } from 'react';
import { Check, Layers, Palette, Plus, Send, Trash2 } from 'lucide-react';
import type { LedSegment, LightingState } from '../types/lighting';
import { clamp, hexToRgb, kelvinToRgb, rgbToHex } from '../utils/color';

interface ZonesViewProps {
  state: LightingState;
  maxZones?: number;
  onApplySegments: (segments: LedSegment[]) => Promise<void>;
}

interface ZonePreset {
  id: string;
  name: string;
  colors: Array<[number, number, number]>;
}

const ZONE_PRESETS: ZonePreset[] = [
  {
    id: 'warm-horizon',
    name: 'Warm Horizon',
    colors: [
      [255, 118, 44],
      [255, 178, 92],
      [255, 134, 58],
    ],
  },
  {
    id: 'nordic-frost',
    name: 'Nordic Frost',
    colors: [
      [40, 178, 172],
      [88, 168, 245],
      [158, 198, 255],
    ],
  },
  {
    id: 'ember-lounge',
    name: 'Ember Lounge',
    colors: [
      [220, 58, 32],
      [255, 138, 36],
      [255, 192, 92],
      [220, 58, 32],
    ],
  },
  {
    id: 'gallery-warmth',
    name: 'Gallery Wash',
    colors: [
      [255, 152, 68],
      [255, 206, 142],
      [245, 232, 212],
      [255, 152, 68],
    ],
  },
  {
    id: 'coastal-dusk',
    name: 'Coastal Dusk',
    colors: [
      [255, 112, 74],
      [196, 86, 132],
      [62, 118, 214],
      [34, 174, 214],
    ],
  },
  {
    id: 'botanical',
    name: 'Botanical',
    colors: [
      [28, 168, 108],
      [112, 214, 142],
      [255, 194, 108],
    ],
  },
];

const ZONE_SWATCHES: Array<[number, number, number]> = [
  [255, 156, 68],
  [255, 210, 148],
  [245, 244, 240],
  [255, 76, 48],
  [255, 128, 32],
  [24, 208, 124],
  [28, 184, 204],
  [48, 136, 255],
  [148, 102, 255],
  [242, 72, 158],
];

function buildEqualZones(numLeds: number, count: number, palette?: Array<[number, number, number]>): LedSegment[] {
  const safeLeds = clamp(numLeds, 1, 400);
  const safeCount = clamp(count, 1, Math.min(8, safeLeds));
  const result: LedSegment[] = [];
  for (let i = 0; i < safeCount; i++) {
    const start = Math.floor((i * safeLeds) / safeCount);
    const end = i === safeCount - 1 ? safeLeds - 1 : Math.floor(((i + 1) * safeLeds) / safeCount) - 1;
    const col = palette
      ? palette[i % palette.length]
      : ZONE_SWATCHES[i % ZONE_SWATCHES.length];
    result.push({
      start,
      end: Math.max(start, end),
      r: col[0],
      g: col[1],
      b: col[2],
      label: `Zone ${i + 1}`,
    });
  }
  return result;
}

export const ZonesView: React.FC<ZonesViewProps> = ({
  state,
  maxZones = 8,
  onApplySegments,
}) => {
  const [segments, setSegments] = useState<LedSegment[]>(() =>
    state.segments.length > 0
      ? state.segments.map((s, i) => ({ ...s, label: s.label || `Zone ${i + 1}` }))
      : buildEqualZones(state.numLeds, 3)
  );
  const [selectedIdx, setSelectedIdx] = useState<number>(0);
  const [pushing, setPushing] = useState(false);
  const [appliedOnce, setAppliedOnce] = useState(false);

  // Keep ranges within updated numLeds
  useEffect(() => {
    setSegments((prev) => {
      const maxIdx = Math.max(0, state.numLeds - 1);
      const needsClamp = prev.some((s) => s.end > maxIdx || s.start > maxIdx);
      if (!needsClamp) return prev;
      return buildEqualZones(
        state.numLeds,
        prev.length,
        prev.map((s) => [s.r, s.g, s.b])
      );
    });
  }, [state.numLeds]);

  const activeZone = segments[selectedIdx] || segments[0];

  const updateZone = (idx: number, patch: Partial<LedSegment>) => {
    setSegments((prev) =>
      prev.map((seg, i) => (i === idx ? { ...seg, ...patch } : seg))
    );
    setAppliedOnce(false);
  };

  const handleSplitCount = (count: number) => {
    const next = buildEqualZones(
      state.numLeds,
      count,
      segments.map((s) => [s.r, s.g, s.b])
    );
    setSegments(next);
    setSelectedIdx(0);
    setAppliedOnce(false);
  };

  const handleAddZone = () => {
    if (segments.length >= maxZones) return;
    handleSplitCount(segments.length + 1);
  };

  const handleRemoveZone = (idx: number) => {
    if (segments.length <= 2) return;
    const remainingColors = segments
      .filter((_, i) => i !== idx)
      .map((s): [number, number, number] => [s.r, s.g, s.b]);
    const next = buildEqualZones(state.numLeds, remainingColors.length, remainingColors);
    setSegments(next);
    setSelectedIdx(Math.min(selectedIdx, next.length - 1));
    setAppliedOnce(false);
  };

  const applyPreset = async (preset: ZonePreset) => {
    const next = buildEqualZones(state.numLeds, preset.colors.length, preset.colors);
    setSegments(next);
    setSelectedIdx(0);
    setPushing(true);
    try {
      await onApplySegments(next);
      setAppliedOnce(true);
    } finally {
      setPushing(false);
    }
  };

  const handlePushToStrip = async () => {
    setPushing(true);
    try {
      await onApplySegments(segments);
      setAppliedOnce(true);
    } finally {
      setPushing(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Interactive Visual Strip Painter */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="card-header" style={{ marginBottom: 0 }}>
          <div>
            <h2 className="card-title">Multi-Zone Strip Painter</h2>
            <p className="card-subtitle">
              Split your {state.numLeds}-LED strip into independent color zones and push to ESP32
            </p>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={handlePushToStrip}
            disabled={pushing}
          >
            {appliedOnce ? <Check size={15} /> : <Send size={15} />}
            {pushing ? 'Applying...' : appliedOnce ? 'Applied to Strip' : 'Apply Zones'}
          </button>
        </div>

        {/* Equal-split count selector */}
        <div className="chip-row">
          <span className="section-label" style={{ margin: 0, marginRight: 6 }}>
            Zones:
          </span>
          {[2, 3, 4, 6, 8]
            .filter((n) => n <= maxZones)
            .map((n) => (
              <button
                key={n}
                type="button"
                className={`choice-chip mono ${segments.length === n ? 'active' : ''}`}
                onClick={() => handleSplitCount(n)}
              >
                {n}
              </button>
            ))}
          {segments.length < maxZones && (
            <button type="button" className="btn btn-sm" onClick={handleAddZone}>
              <Plus size={14} /> Add Zone
            </button>
          )}
        </div>

        {/* Interactive Strip Bar */}
        <div className="zones-bar" role="listbox" aria-label="LED strip zones">
          {segments.map((seg, idx) => {
            const span = Math.max(1, seg.end - seg.start + 1);
            return (
              <button
                key={`${seg.start}-${seg.end}-${idx}`}
                type="button"
                className={`zone-slice ${selectedIdx === idx ? 'selected' : ''}`}
                style={{
                  flex: span,
                  backgroundColor: `rgb(${seg.r}, ${seg.g}, ${seg.b})`,
                }}
                onClick={() => setSelectedIdx(idx)}
                title={`${seg.label || `Zone ${idx + 1}`}: LEDs ${seg.start}–${seg.end}`}
              >
                <span className="zone-slice-label mono">Z{idx + 1}</span>
              </button>
            );
          })}
        </div>

        <div className="slider-label-row mono" style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
          <span>LED 0</span>
          <span>Click any zone above to edit color &amp; bulb range</span>
          <span>LED {Math.max(0, state.numLeds - 1)}</span>
        </div>
      </div>

      {/* Bottom 2-column inspector + presets */}
      <div className="zones-layout">
        {/* Selected Zone Editor */}
        {activeZone && (
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="card-header" style={{ marginBottom: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span
                  className="color-swatch-dot"
                  style={{
                    width: 18,
                    height: 18,
                    backgroundColor: `rgb(${activeZone.r}, ${activeZone.g}, ${activeZone.b})`,
                  }}
                />
                <div>
                  <h3 className="card-title">{activeZone.label || `Zone ${selectedIdx + 1}`}</h3>
                  <p className="card-subtitle mono">
                    LEDs {activeZone.start} – {activeZone.end} ({activeZone.end - activeZone.start + 1} bulbs)
                  </p>
                </div>
              </div>

              {segments.length > 2 && (
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={() => handleRemoveZone(selectedIdx)}
                  title="Remove zone"
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>

            {/* Color Picker + Swatches */}
            <div className="field-group">
              <label className="field-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Palette size={13} /> Zone Color
              </label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <input
                  type="color"
                  value={rgbToHex(activeZone.r, activeZone.g, activeZone.b)}
                  onChange={(e) => {
                    const rgb = hexToRgb(e.target.value);
                    if (rgb) updateZone(selectedIdx, rgb);
                  }}
                  style={{
                    width: 48,
                    height: 40,
                    padding: 3,
                    borderRadius: 10,
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--bg-canvas)',
                    cursor: 'pointer',
                  }}
                />
                <span className="strip-chip mono">
                  {rgbToHex(activeZone.r, activeZone.g, activeZone.b)}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => updateZone(selectedIdx, kelvinToRgb(2700))}
                >
                  2700K
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => updateZone(selectedIdx, kelvinToRgb(5000))}
                >
                  5000K
                </button>
              </div>
            </div>

            <div className="quick-swatches" style={{ justifyContent: 'flex-start' }}>
              {ZONE_SWATCHES.map(([r, g, b], i) => (
                <button
                  key={i}
                  type="button"
                  className="quick-swatch"
                  style={{ backgroundColor: `rgb(${r}, ${g}, ${b})` }}
                  onClick={() => updateZone(selectedIdx, { r, g, b })}
                  aria-label={`Set zone color ${rgbToHex(r, g, b)}`}
                />
              ))}
            </div>

            {/* Bulb Range Sliders */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
              <div className="field-group">
                <label className="field-label mono">Start LED ({activeZone.start})</label>
                <input
                  type="number"
                  min={0}
                  max={activeZone.end}
                  value={activeZone.start}
                  className="text-input mono"
                  onChange={(e) => {
                    const val = clamp(Number(e.target.value) || 0, 0, activeZone.end);
                    updateZone(selectedIdx, { start: val });
                  }}
                />
              </div>
              <div className="field-group">
                <label className="field-label mono">End LED ({activeZone.end})</label>
                <input
                  type="number"
                  min={activeZone.start}
                  max={Math.max(0, state.numLeds - 1)}
                  value={activeZone.end}
                  className="text-input mono"
                  onChange={(e) => {
                    const val = clamp(
                      Number(e.target.value) || 0,
                      activeZone.start,
                      Math.max(0, state.numLeds - 1)
                    );
                    updateZone(selectedIdx, { end: val });
                  }}
                />
              </div>
            </div>

            {/* All Zones Compact List */}
            <div className="zone-list">
              {segments.map((seg, idx) => (
                <div
                  key={idx}
                  className={`zone-item ${selectedIdx === idx ? 'selected' : ''}`}
                  onClick={() => setSelectedIdx(idx)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') setSelectedIdx(idx);
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span
                      className="color-swatch-dot"
                      style={{ backgroundColor: `rgb(${seg.r}, ${seg.g}, ${seg.b})` }}
                    />
                    <span style={{ fontWeight: 600, fontSize: 13 }}>
                      {seg.label || `Zone ${idx + 1}`}
                    </span>
                  </div>
                  <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    {seg.start}..{seg.end} · {rgbToHex(seg.r, seg.g, seg.b)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Curated Multi-Zone Gradients */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="card-header" style={{ marginBottom: 0 }}>
            <div>
              <h3 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <Layers size={15} /> Architectural Gradients
              </h3>
              <p className="card-subtitle">One-tap calibrated multi-zone distributions</p>
            </div>
          </div>

          <div className="preset-gradients">
            {ZONE_PRESETS.map((preset) => {
              const stops = preset.colors.map(([r, g, b]) => `rgb(${r}, ${g}, ${b})`).join(', ');
              return (
                <button
                  key={preset.id}
                  type="button"
                  className="gradient-btn"
                  onClick={() => applyPreset(preset)}
                >
                  <div
                    className="gradient-preview"
                    style={{ background: `linear-gradient(90deg, ${stops})` }}
                  />
                  <div>
                    <div className="effect-name">{preset.name}</div>
                    <div className="effect-sub mono">{preset.colors.length} zones</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
