import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { SpeechRecognition as NativeSpeech } from '@capacitor-community/speech-recognition';
import { CornerDownLeft, Mic, MicOff, X } from 'lucide-react';
import type { AutomationScript, LightingState } from '../types/lighting';
import { parseVoiceCommand, type VoiceParseResult } from '../engine/voiceParser';

interface VoiceAssistantProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  state: LightingState;
  scripts: AutomationScript[];
  onExecuteResult: (result: VoiceParseResult) => void;
}

interface WebSpeechRecognitionEvent {
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
}

interface WebSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: WebSpeechRecognitionEvent) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

const EXAMPLE_COMMANDS = [
  'Change color to emerald',
  'Warm white at 65%',
  'Aurora effect',
  'Fireplace dimmer',
  'Run movie night',
  'Morning wake up',
  'Set 200 LEDs',
  'Turn off lights',
];

export const VoiceAssistant: React.FC<VoiceAssistantProps> = ({
  open,
  onOpenChange,
  state,
  scripts,
  onExecuteResult,
}) => {
  const [listening, setListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [typedCommand, setTypedCommand] = useState('');
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const webRecRef = useRef<WebSpeechRecognition | null>(null);

  const runCommand = useCallback(
    (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      setTranscript(clean);
      const parsed = parseVoiceCommand(clean, state, scripts);
      setFeedback({ ok: parsed.matched, text: parsed.summary });
      if (parsed.matched) {
        onExecuteResult(parsed);
      }
    },
    [onExecuteResult, scripts, state]
  );

  const stopListening = useCallback(async () => {
    setListening(false);
    if (webRecRef.current) {
      try {
        webRecRef.current.stop();
      } catch {
        // ignore
      }
      webRecRef.current = null;
    }
    if (Capacitor.isNativePlatform()) {
      await NativeSpeech.stop().catch(() => {});
    }
  }, []);

  const startListening = useCallback(async () => {
    setFeedback(null);
    setTranscript('');

    if (Capacitor.isNativePlatform()) {
      try {
        const { available } = await NativeSpeech.available();
        if (!available) {
          setFeedback({ ok: false, text: 'Speech recognition unavailable on this device. Use quick command below.' });
          return;
        }
        const perms = await NativeSpeech.checkPermissions();
        if (perms.speechRecognition !== 'granted') {
          await NativeSpeech.requestPermissions();
        }
        setListening(true);
        const result = await NativeSpeech.start({
          language: 'en-US',
          maxResults: 1,
          prompt: 'Speak a Lumina lighting command',
          partialResults: false,
          popup: false,
        });
        setListening(false);
        const spoken = result.matches?.[0];
        if (spoken) {
          runCommand(spoken);
        } else {
          setFeedback({ ok: false, text: 'No speech detected. Try again or tap an example.' });
        }
      } catch (err) {
        setListening(false);
        const msg = err instanceof Error ? err.message : 'Microphone error';
        setFeedback({ ok: false, text: `${msg}. You can also type any command below.` });
      }
      return;
    }

    // Web Speech API (Desktop Electron / Chrome / Edge)
    const win = window as unknown as {
      SpeechRecognition?: new () => WebSpeechRecognition;
      webkitSpeechRecognition?: new () => WebSpeechRecognition;
    };
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Ctor) {
      setFeedback({
        ok: false,
        text: 'Web Speech API not supported here — type a command or tap a quick phrase below.',
      });
      return;
    }

    try {
      const rec = new Ctor();
      rec.lang = 'en-US';
      rec.continuous = false;
      rec.interimResults = true;

      let latestText = '';
      rec.onresult = (event) => {
        let combined = '';
        let isFinal = false;
        for (let i = 0; i < event.results.length; i++) {
          combined += event.results[i][0].transcript;
          if (event.results[i].isFinal) isFinal = true;
        }
        latestText = combined.trim();
        setTranscript(latestText);
        if (isFinal && latestText) {
          runCommand(latestText);
        }
      };

      rec.onerror = (ev) => {
        setListening(false);
        setFeedback({
          ok: false,
          text:
            ev.error === 'not-allowed'
              ? 'Microphone permission denied. Type a command below instead.'
              : `Voice input paused (${ev.error || 'offline'}). Type a command below.`,
        });
      };

      rec.onend = () => {
        setListening(false);
        webRecRef.current = null;
      };

      webRecRef.current = rec;
      setListening(true);
      rec.start();
    } catch {
      setListening(false);
      setFeedback({ ok: false, text: 'Could not start microphone. Type a command below.' });
    }
  }, [runCommand]);

  useEffect(() => {
    if (!open) {
      stopListening();
    }
  }, [open, stopListening]);

  const handleSubmitTyped = (e: React.FormEvent) => {
    e.preventDefault();
    if (!typedCommand.trim()) return;
    runCommand(typedCommand);
    setTypedCommand('');
  };

  return (
    <>
      {/* Floating Voice Orb Button */}
      <button
        type="button"
        className={`voice-fab ${listening ? 'listening' : ''}`}
        onClick={() => onOpenChange(true)}
        aria-label="Open Lumina Voice Assistant"
        title="Voice Control"
      >
        <Mic size={22} />
      </button>

      {open && (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) onOpenChange(false);
          }}
        >
          <div className="modal-panel">
            <div className="card-header" style={{ marginBottom: 0 }}>
              <div>
                <h3 className="card-title">Lumina Voice Control</h3>
                <p className="card-subtitle">
                  Natural commands for colors, Kelvin, brightness, effects &amp; scripts
                </p>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-icon"
                onClick={() => onOpenChange(false)}
                aria-label="Close voice modal"
              >
                <X size={16} />
              </button>
            </div>

            {/* Live Waveform + Mic Trigger */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 14,
                padding: '18px 14px',
                borderRadius: 16,
                background: 'var(--bg-canvas)',
                border: '1px solid var(--border-hairline)',
              }}
            >
              <div className={`voice-wave ${listening ? 'active' : ''}`} aria-hidden="true">
                {Array.from({ length: 7 }).map((_, i) => (
                  <span key={i} className="voice-bar" />
                ))}
              </div>

              <div
                style={{
                  minHeight: 24,
                  fontSize: 15,
                  fontWeight: 500,
                  textAlign: 'center',
                  color: transcript ? 'var(--text-primary)' : 'var(--text-tertiary)',
                }}
              >
                {transcript ? `“${transcript}”` : listening ? 'Listening...' : 'Tap microphone to speak'}
              </div>

              <button
                type="button"
                className={`btn ${listening ? 'btn-danger' : 'btn-primary'}`}
                onClick={listening ? stopListening : startListening}
                style={{ minWidth: 164 }}
              >
                {listening ? <MicOff size={15} /> : <Mic size={15} />}
                {listening ? 'Stop Listening' : 'Start Listening'}
              </button>

              {feedback && (
                <div
                  style={{
                    fontSize: 12.5,
                    color: feedback.ok ? 'var(--semantic-ok)' : 'var(--semantic-warn)',
                    textAlign: 'center',
                  }}
                >
                  {feedback.text}
                </div>
              )}
            </div>

            {/* Quick Text Command Box */}
            <form onSubmit={handleSubmitTyped} style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                className="text-input"
                value={typedCommand}
                onChange={(e) => setTypedCommand(e.target.value)}
                placeholder='Type a command, e.g. "sunset orange 50%"...'
                aria-label="Type a voice command"
              />
              <button type="submit" className="btn btn-primary" style={{ height: 40 }}>
                <CornerDownLeft size={15} /> Run
              </button>
            </form>

            {/* One-tap Example Pills */}
            <div>
              <p className="section-label">Quick Phrases</p>
              <div className="example-pills">
                {EXAMPLE_COMMANDS.map((cmd) => (
                  <button
                    key={cmd}
                    type="button"
                    className="example-pill"
                    onClick={() => runCommand(cmd)}
                  >
                    {cmd}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
