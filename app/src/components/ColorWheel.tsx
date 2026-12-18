import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Sun, Thermometer, Zap } from 'lucide-react';
import type { LightingState, StateUpdatePayload } from '../types/lighting';
import {
  brightnessToPercent,
  clamp,
  estimateCurrentMa,
  estimateKelvinFromRgb,
  hsvToRgb,
  kelvinToRgb,
  percentToBrightness,
  rgbToHex,
  rgbToHsv,
} from '../utils/color';

interface ColorWheelProps {
  state: LightingState;
  onChange: (patch: StateUpdatePayload, immediate?: boolean) => void;
}

const WHEEL_SIZE = 236;

const QUICK_SWATCHES: Array<{ label: string; r: number; g: number; b: number }> = [
  { label: '2200K Candle', ...kelvinToRgb(2200) },
  { label: '2700K Warm', ...kelvinToRgb(2700) },
  { label: '4800K Studio', ...kelvinToRgb(4800) },
  { label: 'Amber', r: 255, g: 138, b: 36 },
  { label: 'Coral', r: 255, g: 82, b: 68 },
  { label: 'Emerald', r: 24, g: 208, b: 124 },
  { label: 'Cerulean', r: 38, g: 156, b: 255 },
  { label: 'Lavender', r: 164, g: 126, b: 255 },
];

export const ColorWheel: React.FC<ColorWheelProps> = ({ state, onChange }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draggingRef = useRef(false);
  const [kelvin, setKelvin] = useState<number>(() => estimateKelvinFromRgb(state.r, state.g, state.b) ?? 3000);

  const hsv = useMemo(() => rgbToHsv(state.r, state.g, state.b), [state.r, state.g, state.b]);
  const estimatedK = useMemo(() => estimateKelvinFromRgb(state.r, state.g, state.b), [state.r, state.g, state.b]);
  const power = useMemo(() => estimateCurrentMa(state), [state]);
  const brightnessPct = brightnessToPercent(state.brightness);
  const hex = rgbToHex(state.r, state.g, state.b);

  useEffect(() => {
    if (estimatedK !== null) {
      setKelvin(estimatedK);
    }
  }, [estimatedK]);

  // Draw crisp high-DPI hue/saturation wheel once
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = WHEEL_SIZE * dpr;
    canvas.height = WHEEL_SIZE * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const size = WHEEL_SIZE * dpr;
    const radius = size / 2;
    const img = ctx.createImageData(size, size);
    const data = img.data;

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = x - radius + 0.5;
        const dy = y - radius + 0.5;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const idx = (y * size + x) * 4;

        if (dist <= radius) {
          const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
          const hue = (angle + 360) % 360;
          const sat = clamp(dist / radius, 0, 1);
          const { r, g, b } = hsvToRgb(hue, sat, 1);
          // Smooth edge antialiasing
          const edgeAlpha = dist > radius - 1.5 ? clamp((radius - dist) / 1.5, 0, 1) : 1;
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
          data[idx + 3] = Math.round(edgeAlpha * 255);
        } else {
          data[idx + 3] = 0;
        }
      }
    }

    ctx.putImageData(img, 0, 0);
  }, []);

  const pickColorFromPointer = useCallback(
    (clientX: number, clientY: number, immediate = false) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const radius = rect.width / 2;
      const dx = clientX - cx;
      const dy = clientY - cy;
      const dist = Math.min(radius, Math.sqrt(dx * dx + dy * dy));
      const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
      const hue = (angle + 360) % 360;
      const sat = clamp(dist / radius, 0, 1);
      const rgb = hsvToRgb(hue, sat, 1);

      const needsColorEffect = !['solid', 'breathe', 'comet', 'chase', 'sparkle', 'strobe'].includes(
        state.effect
      );

      onChange(
        {
          on: true,
          r: rgb.r,
          g: rgb.g,
          b: rgb.b,
          ...(needsColorEffect ? { effect: 'solid' } : {}),
        },
        immediate
      );
    },
    [onChange, state.effect]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    pickColorFromPointer(e.clientX, e.clientY, false);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    pickColorFromPointer(e.clientX, e.clientY, false);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    e.currentTarget.releasePointerCapture(e.pointerId);
    pickColorFromPointer(e.clientX, e.clientY, true);
  };

  const handleKelvinChange = (nextK: number, immediate = false) => {
    setKelvin(nextK);
    const rgb = kelvinToRgb(nextK);
    const needsColorEffect = !['solid', 'breathe', 'comet', 'chase', 'sparkle', 'strobe'].includes(
      state.effect
    );
    onChange(
      {
        on: true,
        r: rgb.r,
        g: rgb.g,
        b: rgb.b,
        ...(needsColorEffect ? { effect: 'solid' } : {}),
      },
      immediate
    );
  };

  // Compute thumb position on wheel
  const thumbRadius = (WHEEL_SIZE / 2 - 6) * hsv.s;
  const thumbRad = (hsv.h * Math.PI) / 180;
  const thumbX = WHEEL_SIZE / 2 + Math.cos(thumbRad) * thumbRadius;
  const thumbY = WHEEL_SIZE / 2 + Math.sin(thumbRad) * thumbRadius;

  const powerPercent = clamp((power.effectiveMa / Math.max(500, state.maxMa)) * 100, 2, 100);

  return (
    <div className="card color-studio">
      <div className="card-header" style={{ marginBottom: 4 }}>
        <div>
          <h2 className="card-title">Chromatic Control</h2>
          <p className="card-subtitle">Drag spectrum wheel or dial architectural white</p>
        </div>
        <div className="color-swatch-pill mono">
          <span
            className="color-swatch-dot"
            style={{ backgroundColor: `rgb(${state.r}, ${state.g}, ${state.b})` }}
          />
          {hex}
        </div>
      </div>

      {/* Interactive Hue / Saturation Wheel */}
      <div className="wheel-stage">
        <div
          className="wheel-container"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          role="slider"
          aria-label="Color wheel picker"
          aria-valuetext={hex}
        >
          <canvas ref={canvasRef} className="wheel-canvas" />
          <div
            className="wheel-thumb"
            style={{
              left: `${thumbX}px`,
              top: `${thumbY}px`,
              backgroundColor: `rgb(${state.r}, ${state.g}, ${state.b})`,
            }}
          />
        </div>

        <div className="quick-swatches" aria-label="Quick color presets">
          {QUICK_SWATCHES.map((sw) => (
            <button
              key={sw.label}
              type="button"
              className="quick-swatch"
              title={sw.label}
              aria-label={sw.label}
              style={{ backgroundColor: `rgb(${sw.r}, ${sw.g}, ${sw.b})` }}
              onClick={() =>
                onChange(
                  {
                    on: true,
                    r: sw.r,
                    g: sw.g,
                    b: sw.b,
                    ...(!['solid', 'breathe', 'comet', 'chase', 'sparkle', 'strobe'].includes(
                      state.effect
                    )
                      ? { effect: 'solid' }
                      : {}),
                  },
                  true
                )
              }
            />
          ))}
        </div>
      </div>

      {/* Tactile Pill Brightness Slider */}
      <div className="slider-block">
        <div className="slider-label-row">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Sun size={14} /> Luminance
          </span>
          <span className="slider-value mono">{brightnessPct}%</span>
        </div>
        <div className="pill-slider-wrap">
          <div
            className="pill-slider-fill"
            style={{
              width: `${Math.max(8, brightnessPct)}%`,
              background: `linear-gradient(90deg, rgba(${state.r}, ${state.g}, ${state.b}, 0.35), rgba(${state.r}, ${state.g}, ${state.b}, 0.85))`,
            }}
          />
          <input
            type="range"
            min={1}
            max={100}
            value={Math.max(1, brightnessPct)}
            className="pill-slider-input"
            aria-label="Brightness"
            onChange={(e) =>
              onChange({ on: true, brightness: percentToBrightness(Number(e.target.value)) }, false)
            }
            onPointerUp={(e) =>
              onChange(
                { on: true, brightness: percentToBrightness(Number((e.target as HTMLInputElement).value)) },
                true
              )
            }
          />
        </div>
      </div>

      {/* Kelvin White Temperature Slider */}
      <div className="slider-block">
        <div className="slider-label-row">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Thermometer size={14} /> Color Temperature
          </span>
          <span className="slider-value mono">
            {estimatedK ? `${estimatedK}K` : `${kelvin}K`}
          </span>
        </div>
        <input
          type="range"
          min={2000}
          max={6500}
          step={50}
          value={kelvin}
          className="kelvin-slider"
          aria-label="White color temperature in Kelvin"
          onChange={(e) => handleKelvinChange(Number(e.target.value), false)}
          onPointerUp={(e) =>
            handleKelvinChange(Number((e.target as HTMLInputElement).value), true)
          }
        />
        <div className="slider-label-row mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
          <span>2000K Warm</span>
          <span>4000K Neutral</span>
          <span>6500K Crisp</span>
        </div>
      </div>

      {/* Live Estimated Power Draw Meter */}
      <div className="power-meter">
        <div className="slider-label-row">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Zap size={13} /> Power Envelope (5V Supply)
          </span>
          <span className="slider-value mono">
            {power.effectiveMa} / {state.maxMa} mA
            {power.limited ? ' · Clamped' : ''}
          </span>
        </div>
        <div className="power-bar-track">
          <div
            className={`power-bar-fill ${powerPercent > 82 || power.limited ? 'is-high' : ''}`}
            style={{ width: `${powerPercent}%` }}
          />
        </div>
        <div className="slider-label-row mono" style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
          <span>Est. {power.watts} W across {state.numLeds} WS2812B</span>
          <span>{state.rgbOrder}</span>
        </div>
      </div>
    </div>
  );
};
