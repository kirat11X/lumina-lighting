import type { RemotePairingPayload } from '../types/lighting';

export interface ParsedWifiQr {
  kind: 'wifi';
  ssid: string;
  password: string;
  security: string;
  hidden: boolean;
  raw: string;
}

export interface ParsedRemotePairingQr {
  kind: 'lumina-remote';
  payload: RemotePairingPayload;
  raw: string;
}

export interface ParsedUrlQr {
  kind: 'url';
  url: string;
  raw: string;
}

export type ParsedQrResult = ParsedWifiQr | ParsedRemotePairingQr | ParsedUrlQr;

function unescapeWifiField(val: string): string {
  let out = '';
  for (let i = 0; i < val.length; i++) {
    if (val[i] === '\\' && i + 1 < val.length) {
      const next = val[i + 1];
      if (next === ';' || next === ':' || next === '\\' || next === '"' || next === ',') {
        out += next;
        i++;
        continue;
      }
    }
    out += val[i];
  }
  return out;
}

/**
 * Splits a `WIFI:...` body into key:value tokens while respecting escaped `\;` delimiters.
 */
function parseWifiFields(body: string): Record<string, string> {
  const fields: Record<string, string> = {};
  let token = '';
  let escaped = false;

  const commit = (rawToken: string) => {
    if (!rawToken) return;
    const colonIdx = rawToken.indexOf(':');
    if (colonIdx <= 0) return;
    const key = rawToken.slice(0, colonIdx).trim().toUpperCase();
    const val = unescapeWifiField(rawToken.slice(colonIdx + 1));
    fields[key] = val;
  };

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (escaped) {
      token += '\\' + ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === ';') {
      commit(token);
      token = '';
      continue;
    }
    token += ch;
  }
  if (escaped) token += '\\';
  commit(token);
  return fields;
}

function decodeBase64Utf8(b64: string): string {
  const binary = atob(b64.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function encodeBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function encodeLuminaPairingQr(payload: RemotePairingPayload): string {
  const compact: RemotePairingPayload = {
    cloudKey: payload.cloudKey.trim(),
    wssUrl: payload.wssUrl.trim(),
    ...(payload.broker ? { broker: payload.broker.trim() } : {}),
    ...(payload.port ? { port: payload.port } : {}),
    ...(payload.ip ? { ip: payload.ip.trim() } : {}),
    ...(payload.username ? { username: payload.username } : {}),
    ...(payload.password ? { password: payload.password } : {}),
  };
  return `LUMINA-REMOTE:${encodeBase64Utf8(JSON.stringify(compact))}`;
}

export function parseQrPayload(rawInput: string): ParsedQrResult | null {
  const raw = rawInput.trim();
  if (!raw) return null;

  // 1. Standard Wi-Fi QR Code: WIFI:T:WPA;S:MyNet;P:MyPass;H:false;;
  if (/^WIFI:/i.test(raw)) {
    const body = raw.slice(5);
    const fields = parseWifiFields(body);
    const ssid = fields['S'] || '';
    if (!ssid) return null;
    const rawType = (fields['T'] || 'WPA').toUpperCase();
    const security =
      rawType === 'NOPASS' || rawType === 'NONE' || rawType === ''
        ? 'Open'
        : rawType;
    const password = fields['P'] || '';
    const hidden = (fields['H'] || '').toLowerCase() === 'true';
    return {
      kind: 'wifi',
      ssid,
      password,
      security,
      hidden,
      raw,
    };
  }

  // 2. Lumina Remote Pairing QR Code: LUMINA-REMOTE:<base64-json>
  if (/^LUMINA-REMOTE:/i.test(raw)) {
    const b64 = raw.slice('LUMINA-REMOTE:'.length).trim();
    try {
      const jsonStr = decodeBase64Utf8(b64);
      const parsed = JSON.parse(jsonStr) as Partial<RemotePairingPayload>;
      if (parsed && typeof parsed.cloudKey === 'string' && parsed.cloudKey.trim()) {
        return {
          kind: 'lumina-remote',
          payload: {
            cloudKey: parsed.cloudKey.trim(),
            wssUrl:
              (typeof parsed.wssUrl === 'string' && parsed.wssUrl.trim()) ||
              'wss://broker.emqx.io:8084/mqtt',
            broker: parsed.broker,
            port: parsed.port,
            ip: parsed.ip,
            username: parsed.username,
            password: parsed.password,
          },
          raw,
        };
      }
    } catch {
      return null;
    }
  }

  // 3. Plain HTTP/HTTPS device URL (e.g. Tailscale, Cloudflare Tunnel, or LAN IP)
  if (/^https?:\/\/[^\s]+$/i.test(raw)) {
    return {
      kind: 'url',
      url: raw.replace(/\/+$/, ''),
      raw,
    };
  }

  // Also allow raw IPv4 host QR codes
  if (/^\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?$/.test(raw)) {
    return {
      kind: 'url',
      url: `http://${raw}`,
      raw,
    };
  }

  return null;
}
