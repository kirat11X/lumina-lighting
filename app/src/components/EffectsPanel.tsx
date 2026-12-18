import React from 'react';
import { Gauge, Sparkles } from 'lucide-react';
import {
  CURATED_SCENES,
  EFFECT_CATALOG,
  type CuratedScene,
  type EffectId,
  type LightingState,
  type StateUpdatePayload,
} from '../types/lighting';

interface EffectsPanelProps {
  state: LightingState;
  onChange: (patch: StateUpdatePayload, immediate?: boolean) => void;
  onOpenZones: () => void;
}

export const EffectsPanel: React.FC<EffectsPanelProps> = ({ state, onChange, onOpenZones }) => {
  const applyScene = (scene: CuratedScene) => {
    onChange(
      {
        on: true,
        r: scene.r,
        g: scene.g,
        b: scene.b,
        brightness: scene.brightness,
        effect: scene.effect,
        ...(scene.speed !== undefined ? { speed: scene.speed } : {}),
        ...(scene.intensity !== undefined ? { intensity: scene.intensity } : {}),
      },
      true
    );
  };

  const selectEffect = (id: EffectId) => {
    onChange({ on: true, effect: id }, true);
    if (id === 'segments') {
      onOpenZones();
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Curated Architectural Scenes */}
      <div className="card">
        <div className="card-header" style={{ marginBottom: 12 }}>
          <div>
            <h2 className="card-title">Curated Scenes</h2>
            <p className="card-subtitle">Calibrated one-tap room atmospheres</p>
          </div>
        </div>

        <div className="scenes-row">
          {CURATED_SCENES.map((scene) => (
            <button
              key={scene.id}
              type="button"
              className="scene-pill"
              onClick={() => applyScene(scene)}
            >
              <span
                className="scene-orb"
                style={{
                  background: `radial-gradient(circle at 35% 35%, rgba(255,255,255,0.65), rgb(${scene.r}, ${scene.g}, ${scene.b}))`,
                }}
              />
              <span style={{ minWidth: 0 }}>
                <div className="scene-name">{scene.name}</div>
                <div className="scene-cap">{scene.caption}</div>
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* 12 Effects Library */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="card-header" style={{ marginBottom: 0 }}>
          <div>
            <h2 className="card-title">Lighting Engines</h2>
            <p className="card-subtitle">12 real-time ESP32 shaders at 50 FPS</p>
          </div>
          <span className="strip-chip mono" style={{ fontSize: 11 }}>
            {state.effect}
          </span>
        </div>

        <div className="effects-grid">
          {EFFECT_CATALOG.map((fx) => {
            const active = state.effect === fx.id;
            return (
              <button
                key={fx.id}
                type="button"
                className={`effect-card ${active ? 'active' : ''}`}
                onClick={() => selectEffect(fx.id)}
              >
                <div
                  className="effect-swatch-bar"
                  style={{
                    background: `linear-gradient(90deg, ${fx.swatches[0]}, ${fx.swatches[1]}, ${fx.swatches[2]})`,
                  }}
                />
                <div>
                  <div className="effect-name">{fx.name}</div>
                  <div className="effect-sub">{fx.subtitle}</div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Speed & Intensity Sliders */}
        <div className="effect-controls-grid">
          <div className="slider-block">
            <div className="slider-label-row">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Gauge size={13} /> Motion Speed
              </span>
              <span className="slider-value mono">{state.speed}</span>
            </div>
            <input
              type="range"
              min={1}
              max={100}
              value={state.speed}
              className="lumina-range"
              aria-label="Effect speed"
              onChange={(e) => onChange({ speed: Number(e.target.value) }, false)}
              onPointerUp={(e) =>
                onChange({ speed: Number((e.target as HTMLInputElement).value) }, true)
              }
            />
          </div>

          <div className="slider-block">
            <div className="slider-label-row">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Sparkles size={13} /> Intensity
              </span>
              <span className="slider-value mono">{state.intensity}</span>
            </div>
            <input
              type="range"
              min={1}
              max={100}
              value={state.intensity}
              className="lumina-range"
              aria-label="Effect intensity"
              onChange={(e) => onChange({ intensity: Number(e.target.value) }, false)}
              onPointerUp={(e) =>
                onChange({ intensity: Number((e.target as HTMLInputElement).value) }, true)
              }
            />
          </div>
        </div>
      </div>
    </div>
  );
};
