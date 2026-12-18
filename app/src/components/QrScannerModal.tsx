import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  Camera,
  Check,
  Globe,
  Image as ImageIcon,
  Link2,
  Lock,
  QrCode,
  RefreshCw,
  Wifi,
  X,
} from 'lucide-react';
import { parseQrPayload, type ParsedQrResult } from '../utils/wifiQr';

interface QrScannerModalProps {
  open: boolean;
  expectedKind?: 'wifi' | 'lumina-remote' | 'any';
  title?: string;
  subtitle?: string;
  confirmLabel?: string;
  onClose: () => void;
  onConfirm: (parsed: ParsedQrResult) => void;
}

export const QrScannerModal: React.FC<QrScannerModalProps> = ({
  open,
  expectedKind = 'any',
  title = 'Scan QR Code',
  subtitle = 'Point camera at a Wi-Fi or Lumina pairing QR, or upload a screenshot',
  confirmLabel,
  onClose,
  onConfirm,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);

  const [cameraState, setCameraState] = useState<'idle' | 'starting' | 'active' | 'unavailable'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [decoded, setDecoded] = useState<ParsedQrResult | null>(null);

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const acceptRawQr = useCallback(
    (rawData: string): boolean => {
      const parsed = parseQrPayload(rawData);
      if (!parsed) {
        setErrorMsg('QR code detected, but it is not a Wi-Fi, Lumina Remote, or Device URL QR.');
        return false;
      }
      if (expectedKind !== 'any' && parsed.kind !== expectedKind) {
        const expectedLabel =
          expectedKind === 'wifi' ? 'Wi-Fi (WIFI:T:...)' : 'Lumina Remote Pairing';
        setErrorMsg(`Expected a ${expectedLabel} QR code, but scanned a ${parsed.kind} code.`);
        return false;
      }
      setErrorMsg(null);
      setDecoded(parsed);
      stopCamera();
      return true;
    },
    [expectedKind, stopCamera]
  );

  const startCamera = useCallback(async () => {
    stopCamera();
    setErrorMsg(null);
    setDecoded(null);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraState('unavailable');
      setErrorMsg('Camera is unavailable in this environment. Use "Scan from Image / Screenshot" below.');
      return;
    }

    setCameraState('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) {
        stopCamera();
        return;
      }
      video.srcObject = stream;
      await video.play();
      setCameraState('active');

      const scanFrame = () => {
        const vid = videoRef.current;
        const canvas = canvasRef.current;
        if (!vid || !canvas || !streamRef.current) return;

        if (vid.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA && vid.videoWidth > 0) {
          const scale = Math.min(1, 720 / Math.max(vid.videoWidth, vid.videoHeight));
          const w = Math.floor(vid.videoWidth * scale);
          const h = Math.floor(vid.videoHeight * scale);
          if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
          }
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            ctx.drawImage(vid, 0, 0, w, h);
            const imgData = ctx.getImageData(0, 0, w, h);
            const code = jsQR(imgData.data, w, h, { inversionAttempts: 'dontInvert' });
            if (code && code.data) {
              const matched = acceptRawQr(code.data);
              if (matched) return;
            }
          }
        }
        rafRef.current = window.requestAnimationFrame(scanFrame);
      };

      rafRef.current = window.requestAnimationFrame(scanFrame);
    } catch (err) {
      setCameraState('unavailable');
      const msg = err instanceof Error ? err.message : 'Camera permission denied';
      setErrorMsg(`Camera not active (${msg}). You can still upload any QR screenshot below.`);
    }
  }, [acceptRawQr, stopCamera]);

  useEffect(() => {
    if (open) {
      startCamera();
    } else {
      stopCamera();
      setDecoded(null);
      setErrorMsg(null);
      setCameraState('idle');
    }
    return () => {
      stopCamera();
    };
  }, [open, startCamera, stopCamera]);

  const handleImageFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErrorMsg(null);
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = canvasRef.current || document.createElement('canvas');
        const maxDim = 1280;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          setErrorMsg('Could not process image in browser canvas.');
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const imageData = ctx.getImageData(0, 0, w, h);
        const code = jsQR(imageData.data, w, h, { inversionAttempts: 'attemptBoth' });
        if (code && code.data) {
          acceptRawQr(code.data);
        } else {
          setErrorMsg('No QR code could be decoded from that image. Try cropping closer to the QR code.');
        }
      };
      img.onerror = () => setErrorMsg('Could not read the selected image file.');
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  };

  if (!open) return null;

  const resolvedConfirmLabel =
    confirmLabel ||
    (decoded?.kind === 'wifi'
      ? 'Connect ESP32 to Wi-Fi'
      : decoded?.kind === 'lumina-remote'
        ? 'Pair & Connect Cloud'
        : 'Use Scanned Address');

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-panel" style={{ maxWidth: 480 }}>
        <div className="card-header" style={{ marginBottom: 0 }}>
          <div>
            <h3 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <QrCode size={16} /> {title}
            </h3>
            <p className="card-subtitle">{subtitle}</p>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            onClick={onClose}
            aria-label="Close QR scanner"
          >
            <X size={16} />
          </button>
        </div>

        {/* Hidden processing canvas */}
        <canvas ref={canvasRef} style={{ display: 'none' }} />
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={handleImageFile}
        />

        {/* Decoded Preview OR Live Camera Viewfinder */}
        {decoded ? (
          <div className="qr-preview-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div className="qr-preview-badge">
                {decoded.kind === 'wifi' ? (
                  <Wifi size={18} />
                ) : decoded.kind === 'lumina-remote' ? (
                  <Globe size={18} />
                ) : (
                  <Link2 size={18} />
                )}
              </div>
              <div>
                <div style={{ fontWeight: 600, fontSize: 14 }}>
                  {decoded.kind === 'wifi'
                    ? 'Wi-Fi Network Detected'
                    : decoded.kind === 'lumina-remote'
                      ? 'Lumina Cloud Pairing Key'
                      : 'Controller Address Detected'}
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  Verified QR payload ready to apply
                </div>
              </div>
            </div>

            {decoded.kind === 'wifi' && (
              <div className="telemetry-grid">
                <div className="telemetry-cell">
                  <div className="telemetry-key">SSID</div>
                  <div className="telemetry-val mono">{decoded.ssid}</div>
                </div>
                <div className="telemetry-cell">
                  <div className="telemetry-key">Security</div>
                  <div className="telemetry-val mono" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    <Lock size={12} /> {decoded.security}
                  </div>
                </div>
                <div className="telemetry-cell" style={{ gridColumn: '1 / -1' }}>
                  <div className="telemetry-key">Password</div>
                  <div className="telemetry-val mono">
                    {decoded.password ? '•'.repeat(Math.min(18, decoded.password.length)) : '(Open network)'}
                  </div>
                </div>
              </div>
            )}

            {decoded.kind === 'lumina-remote' && (
              <div className="telemetry-grid">
                <div className="telemetry-cell" style={{ gridColumn: '1 / -1' }}>
                  <div className="telemetry-key">Cloud Key</div>
                  <div className="telemetry-val mono">{decoded.payload.cloudKey}</div>
                </div>
                <div className="telemetry-cell" style={{ gridColumn: '1 / -1' }}>
                  <div className="telemetry-key">WSS Relay</div>
                  <div className="telemetry-val mono">{decoded.payload.wssUrl}</div>
                </div>
              </div>
            )}

            {decoded.kind === 'url' && (
              <div className="telemetry-cell">
                <div className="telemetry-key">Device URL</div>
                <div className="telemetry-val mono">{decoded.url}</div>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
              <button type="button" className="btn" onClick={startCamera}>
                <RefreshCw size={14} /> Scan Again
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  onConfirm(decoded);
                  onClose();
                }}
              >
                <Check size={15} /> {resolvedConfirmLabel}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="qr-viewfinder">
              <video
                ref={videoRef}
                playsInline
                muted
                className="qr-video"
                style={{ opacity: cameraState === 'active' ? 1 : 0.15 }}
              />
              <div className="qr-reticle" aria-hidden="true">
                <span className="qr-corner tl" />
                <span className="qr-corner tr" />
                <span className="qr-corner bl" />
                <span className="qr-corner br" />
                {cameraState === 'active' && <span className="qr-scanline" />}
              </div>
              {cameraState !== 'active' && (
                <div className="qr-overlay-hint">
                  <Camera size={22} />
                  <span>
                    {cameraState === 'starting'
                      ? 'Requesting camera...'
                      : 'Camera preview inactive'}
                  </span>
                </div>
              )}
            </div>

            {errorMsg && (
              <div
                style={{
                  fontSize: 12.5,
                  color: 'var(--semantic-warn)',
                  background: 'rgba(240, 169, 59, 0.08)',
                  border: '1px solid rgba(240, 169, 59, 0.25)',
                  borderRadius: 10,
                  padding: '9px 12px',
                }}
              >
                {errorMsg}
              </div>
            )}

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: 1 }}
                onClick={() => fileInputRef.current?.click()}
              >
                <ImageIcon size={15} /> Scan from Image / Screenshot
              </button>
              {cameraState === 'unavailable' && (
                <button type="button" className="btn" onClick={startCamera}>
                  <Camera size={15} /> Retry Camera
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
