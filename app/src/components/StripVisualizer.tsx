import React, { useEffect, useRef } from 'react';
import { EFFECT_CATALOG, type LightingState } from '../types/lighting';
import { brightnessToPercent, clamp, estimateCurrentMa, hsvToRgb, rgbToHex } from '../utils/color';

interface StripVisualizerProps {
  state: LightingState;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

function samplePalette(
  t: number,
  stops: Array<[number, number, number]>
): [number, number, number] {
  const x = ((t % 1) + 1) % 1;
  const scaled = x * (stops.length - 1);
  const idx = Math.floor(scaled);
  const frac = scaled - idx;
  const c0 = stops[idx];
  const c1 = stops[Math.min(stops.length - 1, idx + 1)];
  return [
    Math.round(lerp(c0[0], c1[0], frac)),
    Math.round(lerp(c0[1], c1[1], frac)),
    Math.round(lerp(c0[2], c1[2], frac)),
  ];
}

const AURORA_STOPS: Array<[number, number, number]> = [
  [18, 198, 152],
  [26, 146, 232],
  [92, 68, 198],
  [36, 224, 174],
  [18, 198, 152],
];

const SUNSET_STOPS: Array<[number, number, number]> = [
  [255, 190, 74],
  [255, 108, 42],
  [196, 46, 72],
  [112, 28, 76],
  [255, 190, 74],
];

const OCEAN_STOPS: Array<[number, number, number]> = [
  [8, 42, 88],
  [14, 118, 184],
  [64, 212, 232],
  [18, 102, 168],
  [8, 42, 88],
];

export const StripVisualizer: React.FC<StripVisualizerProps> = ({ state }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef<LightingState>(state);
  const sparkleBufRef = useRef<Float32Array>(new Float32Array(400));
  const fireHeatRef = useRef<Float32Array>(new Float32Array(400));

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    let rafId = 0;
    const startTime = performance.now();

    const render = (now: number) => {
      const canvas = canvasRef.current;
      if (canvas) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const rect = canvas.getBoundingClientRect();
        const width = Math.max(1, Math.floor(rect.width));
        const height = Math.max(1, Math.floor(rect.height));

        if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
          canvas.width = width * dpr;
          canvas.height = height * dpr;
        }

        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, width, height);

          // Recessed anodized aluminum channel
          ctx.fillStyle = '#090A0C';
          ctx.fillRect(0, 0, width, height);

          const st = stateRef.current;
          const count = clamp(st.numLeds || 300, 1, 400);
          const visCount = Math.min(count, Math.max(48, Math.floor(width / 4.2)));
          const elapsed = (now - startTime) / 1000;
          const speedFactor = 0.25 + (clamp(st.speed, 1, 100) / 100) * 2.4;
          const intensityFactor = clamp(st.intensity, 1, 100) / 100;
          const masterAlpha = st.on ? 0.14 + (clamp(st.brightness, 0, 255) / 255) * 0.86 : 0;

          const padX = 14;
          const innerW = Math.max(10, width - padX * 2);
          const diodeStep = innerW / visCount;
          const centerY = height / 2;

          // Update stateful effects (fire / sparkle)
          if (st.on && st.effect === 'sparkle') {
            const buf = sparkleBufRef.current;
            for (let i = 0; i < visCount; i++) {
              buf[i] = Math.max(0, buf[i] - 0.045 * speedFactor);
            }
            const spawnProb = 0.06 + intensityFactor * 0.22;
            if (Math.random() < spawnProb * speedFactor) {
              const idx = Math.floor(Math.random() * visCount);
              buf[idx] = 1;
            }
          } else if (st.on && st.effect === 'fire') {
            const heat = fireHeatRef.current;
            for (let i = 0; i < visCount; i++) {
              const wave =
                0.5 +
                0.28 * Math.sin(elapsed * 4.2 * speedFactor + i * 0.37) +
                0.22 * Math.cos(elapsed * 7.1 * speedFactor - i * 0.81);
              const flicker = (Math.random() - 0.5) * 0.24 * intensityFactor;
              heat[i] = clamp(lerp(heat[i], wave + flicker, 0.28), 0.12, 1);
            }
          }

          // Compute per-pixel RGB
          const pixels: Array<[number, number, number]> = new Array(visCount);
          for (let i = 0; i < visCount; i++) {
            const u = visCount > 1 ? i / (visCount - 1) : 0;
            if (!st.on || st.brightness <= 0) {
              pixels[i] = [26, 29, 34];
              continue;
            }

            let r = st.r;
            let g = st.g;
            let b = st.b;

            switch (st.effect) {
              case 'solid':
                break;
              case 'breathe': {
                const wave = 0.24 + 0.76 * (0.5 + 0.5 * Math.sin(elapsed * 1.45 * speedFactor));
                r = Math.round(r * wave);
                g = Math.round(g * wave);
                b = Math.round(b * wave);
                break;
              }
              case 'rainbow': {
                const rgb = hsvToRgb((u * 360 + elapsed * 75 * speedFactor) % 360, 0.92, 1);
                r = rgb.r;
                g = rgb.g;
                b = rgb.b;
                break;
              }
              case 'aurora': {
                const t = u * 0.85 + Math.sin(elapsed * 0.55 * speedFactor + u * 4.5) * 0.16 + elapsed * 0.08 * speedFactor;
                [r, g, b] = samplePalette(t, AURORA_STOPS);
                const shimmer = 0.65 + 0.35 * Math.sin(elapsed * 1.6 * speedFactor + u * 9.0);
                r = Math.round(r * shimmer);
                g = Math.round(g * shimmer);
                b = Math.round(b * shimmer);
                break;
              }
              case 'sunset': {
                const t = u * 0.72 + elapsed * 0.06 * speedFactor;
                [r, g, b] = samplePalette(t, SUNSET_STOPS);
                break;
              }
              case 'ocean': {
                const t = u * 0.9 + Math.sin(elapsed * 0.8 * speedFactor + u * 6.0) * 0.12 - elapsed * 0.1 * speedFactor;
                [r, g, b] = samplePalette(t, OCEAN_STOPS);
                break;
              }
              case 'fire': {
                const h = fireHeatRef.current[i] || 0.5;
                r = Math.round(clamp(h * 320, 40, 255));
                g = Math.round(clamp((h - 0.28) * 235, 0, 196));
                b = Math.round(clamp((h - 0.72) * 140, 0, 58));
                break;
              }
              case 'chase': {
                const pos = (i - elapsed * 24 * speedFactor) % 9;
                const dist = ((pos % 9) + 9) % 9;
                const falloff = dist < 3.2 ? 1 - dist / 3.2 : 0.08;
                r = Math.round(r * falloff);
                g = Math.round(g * falloff);
                b = Math.round(b * falloff);
                break;
              }
              case 'comet': {
                const head = (elapsed * 0.42 * speedFactor) % 1;
                let dist = head - u;
                if (dist < 0) dist += 1;
                const tailLen = 0.18 + intensityFactor * 0.22;
                const amp = dist < tailLen ? Math.pow(1 - dist / tailLen, 2.2) : 0.05;
                r = Math.round(lerp(r * amp, 255, dist < 0.025 ? 0.65 : 0));
                g = Math.round(lerp(g * amp, 255, dist < 0.025 ? 0.65 : 0));
                b = Math.round(lerp(b * amp, 255, dist < 0.025 ? 0.65 : 0));
                break;
              }
              case 'sparkle': {
                const sp = sparkleBufRef.current[i] || 0;
                const base = 0.22;
                r = Math.round(clamp(r * base + lerp(r, 255, 0.55) * sp, 0, 255));
                g = Math.round(clamp(g * base + lerp(g, 255, 0.55) * sp, 0, 255));
                b = Math.round(clamp(b * base + lerp(b, 255, 0.55) * sp, 0, 255));
                break;
              }
              case 'strobe': {
                const onPhase = Math.sin(elapsed * 14 * speedFactor) > 0.25;
                if (!onPhase) {
                  r = Math.round(r * 0.07);
                  g = Math.round(g * 0.07);
                  b = Math.round(b * 0.07);
                }
                break;
              }
              case 'segments': {
                const ledIdx = Math.min(count - 1, Math.floor(u * count));
                const seg = st.segments.find((s) => ledIdx >= s.start && ledIdx <= s.end);
                if (seg) {
                  r = seg.r;
                  g = seg.g;
                  b = seg.b;
                } else {
                  r = 24;
                  g = 27;
                  b = 32;
                }
                break;
              }
            }

            pixels[i] = [r, g, b];
          }

          // 1. Continuous soft frosted-diffuser bloom layer
          if (st.on && masterAlpha > 0) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            const glowGrad = ctx.createLinearGradient(padX, 0, width - padX, 0);
            const stops = Math.min(visCount, 24);
            for (let s = 0; s < stops; s++) {
              const pIdx = Math.min(visCount - 1, Math.floor((s / (stops - 1)) * (visCount - 1)));
              const [pr, pg, pb] = pixels[pIdx];
              glowGrad.addColorStop(
                s / (stops - 1),
                `rgba(${pr}, ${pg}, ${pb}, ${(0.28 * masterAlpha).toFixed(3)})`
              );
            }
            ctx.filter = 'blur(9px)';
            ctx.fillStyle = glowGrad;
            ctx.fillRect(padX, centerY - 11, innerW, 22);
            ctx.restore();
          }

          // 2. Frosted diffuser core bar
          const barGrad = ctx.createLinearGradient(padX, 0, width - padX, 0);
          const barStops = Math.min(visCount, 36);
          for (let s = 0; s < barStops; s++) {
            const pIdx = Math.min(visCount - 1, Math.floor((s / (barStops - 1)) * (visCount - 1)));
            const [pr, pg, pb] = pixels[pIdx];
            const alpha = st.on ? (0.35 + 0.65 * masterAlpha).toFixed(3) : '0.45';
            barGrad.addColorStop(s / (barStops - 1), `rgba(${pr}, ${pg}, ${pb}, ${alpha})`);
          }
          ctx.fillStyle = barGrad;
          ctx.beginPath();
          ctx.roundRect(padX, centerY - 4.5, innerW, 9, 4.5);
          ctx.fill();

          // 3. Individual micro WS2812B LED dots along diffuser spine
          for (let i = 0; i < visCount; i++) {
            const x = padX + (i + 0.5) * diodeStep;
            const [pr, pg, pb] = pixels[i];
            if (st.on) {
              const cr = Math.min(255, pr + 55);
              const cg = Math.min(255, pg + 55);
              const cb = Math.min(255, pb + 55);
              ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${(0.55 * masterAlpha).toFixed(3)})`;
            } else {
              ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
            }
            ctx.beginPath();
            ctx.arc(x, centerY, Math.min(2.1, Math.max(1.1, diodeStep * 0.24)), 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  const effectMeta = EFFECT_CATALOG.find((e) => e.id === state.effect) || EFFECT_CATALOG[0];
  const power = estimateCurrentMa(state);
  const pct = brightnessToPercent(state.brightness);

  return (
    <section className="strip-card" aria-label="Live WS2812B LED Strip Preview">
      <div className="strip-meta">
        <div className="strip-meta-left">
          <span className="strip-chip mono">{state.numLeds} LEDs</span>
          <span className="strip-chip">{effectMeta.name}</span>
          <span className="strip-chip mono">{state.on ? `${pct}%` : 'OFF'}</span>
        </div>
        <div className="strip-meta-left">
          <span className="strip-chip mono">{rgbToHex(state.r, state.g, state.b)}</span>
          <span className="strip-chip mono">
            {power.effectiveMa} mA · {power.watts}W
          </span>
        </div>
      </div>

      <div className="strip-canvas-wrap">
        <canvas ref={canvasRef} className="strip-canvas" />
      </div>
    </section>
  );
};
