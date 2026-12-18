import React, { useState } from 'react';
import {
  Clock,
  Edit3,
  Play,
  Plus,
  Repeat,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  EFFECT_CATALOG,
  type AutomationScript,
  type EffectId,
  type ScriptStep,
} from '../types/lighting';
import { createEmptyScript } from '../engine/scripts';
import { brightnessToPercent, clamp, hexToRgb, percentToBrightness, rgbToHex } from '../utils/color';

interface AutomationsViewProps {
  scripts: AutomationScript[];
  activeScriptName: string;
  activeStepIndex: number | null;
  onRunScript: (script: AutomationScript) => Promise<void>;
  onStopScript: () => Promise<void>;
  onSaveScripts: (nextScripts: AutomationScript[]) => void;
}

function formatDuration(ms: number): string {
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem ? `${m}m ${rem}s` : `${m}m`;
}

export const AutomationsView: React.FC<AutomationsViewProps> = ({
  scripts,
  activeScriptName,
  activeStepIndex,
  onRunScript,
  onStopScript,
  onSaveScripts,
}) => {
  const [editingScript, setEditingScript] = useState<AutomationScript | null>(null);
  const [isNew, setIsNew] = useState(false);

  const openCreateModal = () => {
    setIsNew(true);
    setEditingScript(createEmptyScript());
  };

  const openEditModal = (script: AutomationScript) => {
    setIsNew(false);
    setEditingScript({
      ...script,
      steps: script.steps.map((s) => ({ ...s })),
    });
  };

  const handleSaveEditor = () => {
    if (!editingScript) return;
    const trimmedName = editingScript.name.trim() || 'Untitled Script';
    const cleaned: AutomationScript = {
      ...editingScript,
      name: trimmedName,
      steps: editingScript.steps.slice(0, 12),
    };
    if (isNew) {
      onSaveScripts([...scripts, cleaned]);
    } else {
      onSaveScripts(scripts.map((s) => (s.id === cleaned.id ? cleaned : s)));
    }
    setEditingScript(null);
  };

  const handleDeleteScript = (id: string) => {
    onSaveScripts(scripts.filter((s) => s.id !== id));
    if (editingScript?.id === id) {
      setEditingScript(null);
    }
  };

  const updateStep = (idx: number, patch: Partial<ScriptStep>) => {
    setEditingScript((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        steps: prev.steps.map((st, i) => (i === idx ? { ...st, ...patch } : st)),
      };
    });
  };

  const addStep = () => {
    setEditingScript((prev) => {
      if (!prev || prev.steps.length >= 12) return prev;
      const last = prev.steps[prev.steps.length - 1];
      return {
        ...prev,
        steps: [
          ...prev.steps,
          {
            label: `Step ${prev.steps.length + 1}`,
            durationMs: 6000,
            on: true,
            effect: last ? last.effect : 'solid',
            brightness: last ? last.brightness : 160,
            speed: last ? last.speed : 35,
            r: last ? last.r : 255,
            g: last ? last.g : 170,
            b: last ? last.b : 80,
          },
        ],
      };
    });
  };

  const removeStep = (idx: number) => {
    setEditingScript((prev) => {
      if (!prev || prev.steps.length <= 1) return prev;
      return {
        ...prev,
        steps: prev.steps.filter((_, i) => i !== idx),
      };
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div className="card" style={{ padding: '16px 20px' }}>
        <div className="card-header" style={{ marginBottom: 0 }}>
          <div>
            <h2 className="card-title">Automation Script Studio</h2>
            <p className="card-subtitle">
              Multi-step sequences run autonomously on the ESP32 even after closing the app
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {activeScriptName && (
              <button type="button" className="btn btn-danger" onClick={onStopScript}>
                <Square size={13} /> Stop Active
              </button>
            )}
            <button type="button" className="btn btn-primary" onClick={openCreateModal}>
              <Plus size={15} /> New Script
            </button>
          </div>
        </div>
      </div>

      <div className="scripts-grid">
        {scripts.map((script) => {
          const isRunning = activeScriptName.toLowerCase() === script.name.toLowerCase();
          const totalMs = script.steps.reduce((sum, s) => sum + s.durationMs, 0);

          return (
            <article
              key={script.id}
              className={`script-card ${isRunning ? 'is-running' : ''}`}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {isRunning && <span className="script-live-dot" />}
                    <h3 className="card-title" style={{ fontSize: 15 }}>
                      {script.name}
                    </h3>
                  </div>
                  <p className="card-subtitle" style={{ marginTop: 4 }}>
                    {script.description}
                  </p>
                </div>

                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-icon"
                    onClick={() => openEditModal(script)}
                    title="Edit script"
                    aria-label={`Edit ${script.name}`}
                  >
                    <Edit3 size={14} />
                  </button>
                  {!script.builtin && (
                    <button
                      type="button"
                      className="btn btn-sm btn-icon btn-danger"
                      onClick={() => handleDeleteScript(script.id)}
                      title="Delete script"
                      aria-label={`Delete ${script.name}`}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              </div>

              {/* Proportional Step Timeline */}
              <div className="script-timeline">
                {script.steps.map((step, i) => {
                  const isActiveStep = isRunning && activeStepIndex === i;
                  return (
                    <div
                      key={i}
                      className={`script-timeline-seg ${isActiveStep ? 'is-active-step' : ''}`}
                      style={{
                        flex: Math.max(1, step.durationMs),
                        backgroundColor: step.on
                          ? `rgb(${step.r}, ${step.g}, ${step.b})`
                          : '#343942',
                      }}
                      title={`${step.label || `Step ${i + 1}`} · ${step.effect} · ${formatDuration(step.durationMs)}`}
                    />
                  );
                })}
              </div>

              {/* Step Pills */}
              <div className="step-pills">
                {script.steps.map((step, i) => {
                  const isActiveStep = isRunning && activeStepIndex === i;
                  return (
                    <span
                      key={i}
                      className={`step-pill mono ${isActiveStep ? 'is-active-step' : ''}`}
                    >
                      <span
                        className="color-swatch-dot"
                        style={{
                          width: 8,
                          height: 8,
                          backgroundColor: step.on
                            ? `rgb(${step.r}, ${step.g}, ${step.b})`
                            : '#444',
                        }}
                      />
                      {step.label || step.effect} · {formatDuration(step.durationMs)}
                    </span>
                  );
                })}
              </div>

              {/* Footer */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginTop: 'auto',
                  paddingTop: 6,
                }}
              >
                <div
                  className="mono"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    fontSize: 11.5,
                    color: 'var(--text-tertiary)',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Clock size={12} /> {formatDuration(totalMs)}
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Repeat size={12} /> {script.loop ? 'Loop' : 'Once'}
                  </span>
                </div>

                {isRunning ? (
                  <button type="button" className="btn btn-sm btn-danger" onClick={onStopScript}>
                    <Square size={12} /> Stop
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => onRunScript(script)}
                  >
                    <Play size={12} /> Run on ESP32
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>

      {/* Script Editor Modal */}
      {editingScript && (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditingScript(null);
          }}
        >
          <div className="modal-panel" style={{ maxWidth: 640 }}>
            <div className="card-header" style={{ marginBottom: 0 }}>
              <div>
                <h3 className="card-title">{isNew ? 'Create Automation Script' : 'Edit Automation Script'}</h3>
                <p className="card-subtitle">Up to 12 autonomous steps executed directly on ESP32</p>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-icon"
                onClick={() => setEditingScript(null)}
                aria-label="Close editor"
              >
                <X size={16} />
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 12 }}>
              <div className="field-group">
                <label className="field-label">Script Name</label>
                <input
                  type="text"
                  className="text-input"
                  value={editingScript.name}
                  onChange={(e) =>
                    setEditingScript({ ...editingScript, name: e.target.value })
                  }
                  placeholder="e.g. Evening Reading"
                />
              </div>
              <div className="field-group">
                <label className="field-label">Playback</label>
                <button
                  type="button"
                  className={`btn ${editingScript.loop ? 'btn-primary' : ''}`}
                  style={{ height: 40 }}
                  onClick={() =>
                    setEditingScript({ ...editingScript, loop: !editingScript.loop })
                  }
                >
                  <Repeat size={14} /> {editingScript.loop ? 'Loop' : 'Run Once'}
                </button>
              </div>
            </div>

            <div className="field-group">
              <label className="field-label">Description</label>
              <input
                type="text"
                className="text-input"
                value={editingScript.description}
                onChange={(e) =>
                  setEditingScript({ ...editingScript, description: e.target.value })
                }
              />
            </div>

            {/* Steps List */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="slider-label-row">
                <span className="section-label" style={{ margin: 0 }}>
                  Sequence Steps ({editingScript.steps.length}/12)
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={addStep}
                  disabled={editingScript.steps.length >= 12}
                >
                  <Plus size={13} /> Add Step
                </button>
              </div>

              {editingScript.steps.map((step, idx) => (
                <div
                  key={idx}
                  style={{
                    padding: 12,
                    borderRadius: 12,
                    background: 'var(--bg-surface-2)',
                    border: '1px solid var(--border-hairline)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="color"
                      value={rgbToHex(step.r, step.g, step.b)}
                      onChange={(e) => {
                        const rgb = hexToRgb(e.target.value);
                        if (rgb) updateStep(idx, rgb);
                      }}
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 8,
                        border: '1px solid var(--border-subtle)',
                        background: 'transparent',
                        cursor: 'pointer',
                      }}
                    />
                    <input
                      type="text"
                      className="text-input"
                      style={{ height: 34 }}
                      value={step.label || ''}
                      placeholder={`Step ${idx + 1}`}
                      onChange={(e) => updateStep(idx, { label: e.target.value })}
                    />
                    <select
                      className="select-input"
                      style={{ height: 34, maxWidth: 138 }}
                      value={step.effect}
                      onChange={(e) => updateStep(idx, { effect: e.target.value as EffectId })}
                    >
                      {EFFECT_CATALOG.filter((fx) => fx.id !== 'segments').map((fx) => (
                        <option key={fx.id} value={fx.id}>
                          {fx.name}
                        </option>
                      ))}
                    </select>
                    {editingScript.steps.length > 1 && (
                      <button
                        type="button"
                        className="btn btn-sm btn-icon btn-danger"
                        onClick={() => removeStep(idx)}
                        aria-label="Remove step"
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
                    <div className="field-group">
                      <label className="field-label mono" style={{ fontSize: 11 }}>
                        Duration (sec)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={3600}
                        className="text-input mono"
                        style={{ height: 32 }}
                        value={Math.max(1, Math.round(step.durationMs / 1000))}
                        onChange={(e) =>
                          updateStep(idx, {
                            durationMs: clamp(Number(e.target.value) || 1, 1, 3600) * 1000,
                          })
                        }
                      />
                    </div>
                    <div className="field-group">
                      <label className="field-label mono" style={{ fontSize: 11 }}>
                        Brightness ({brightnessToPercent(step.brightness)}%)
                      </label>
                      <input
                        type="range"
                        min={5}
                        max={100}
                        className="lumina-range"
                        style={{ marginTop: 12 }}
                        value={Math.max(5, brightnessToPercent(step.brightness))}
                        onChange={(e) =>
                          updateStep(idx, { brightness: percentToBrightness(Number(e.target.value)) })
                        }
                      />
                    </div>
                    <div className="field-group">
                      <label className="field-label mono" style={{ fontSize: 11 }}>
                        Speed ({step.speed})
                      </label>
                      <input
                        type="range"
                        min={1}
                        max={100}
                        className="lumina-range"
                        style={{ marginTop: 12 }}
                        value={step.speed}
                        onChange={(e) => updateStep(idx, { speed: Number(e.target.value) })}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, paddingTop: 6 }}>
              <button type="button" className="btn" onClick={() => setEditingScript(null)}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={handleSaveEditor}>
                Save Script
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
