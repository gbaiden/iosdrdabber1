export interface CurvePoint {
  tempF: number;
  timeSecs: number;
}

export interface ProfileExport {
  temperature: number;
  holdTime: number;
  modeIdx: number;
  customCurve?: CurvePoint[];
}

const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const CHAR_MAP = Object.fromEntries([...CHARS].map((c, i) => [c, i]));

function toB64(bytes: Uint8Array): string {
  let r = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    r += CHARS[(n >> 18) & 63] + CHARS[(n >> 12) & 63];
    if (i + 1 < bytes.length) r += CHARS[(n >> 6) & 63];
    if (i + 2 < bytes.length) r += CHARS[n & 63];
  }
  return r;
}

function fromB64(s: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i += 4) {
    const c = [CHAR_MAP[s[i]], CHAR_MAP[s[i + 1]] ?? 0, CHAR_MAP[s[i + 2]] ?? 0, CHAR_MAP[s[i + 3]] ?? 0];
    const n = ((c[0] ?? 0) << 18) | ((c[1] ?? 0) << 12) | ((c[2] ?? 0) << 6) | (c[3] ?? 0);
    bytes.push((n >> 16) & 255);
    if (s[i + 2]) bytes.push((n >> 8) & 255);
    if (s[i + 3]) bytes.push(n & 255);
  }
  return new Uint8Array(bytes);
}

const MAIN_BLOCK_BYTES = Math.ceil((5 * 19) / 8); // 12

function packCurvePoint(pt: CurvePoint): number {
  const tf = Math.max(0, Math.min(400, pt.tempF - 250));
  const ts = Math.max(0, Math.min(90, pt.timeSecs));
  return (tf << 7) | ts;
}

function unpackCurvePoint(packed: number): CurvePoint {
  const tf = (packed >> 7) & 0x1FF;
  const ts = packed & 0x7F;
  return { tempF: tf + 250, timeSecs: ts };
}

export function encodeProfiles(profiles: (ProfileExport | null)[]): string {
  const mainSize = MAIN_BLOCK_BYTES;
  // Calculate total size: main block + for each Custom profile: count byte + points
  let curveBytes = 0;
  for (const p of profiles) {
    if (p && p.modeIdx === 5) {
      const n = Math.max(0, Math.min(6, p.customCurve?.length ?? 0));
      curveBytes += 1 + n * 2;
    }
  }
  const buf = new Uint8Array(mainSize + curveBytes);

  // Encode main block (profiles 1-5)
  let bit = 0;
  for (const p of profiles) {
    if (p) {
      const t = Math.max(0, Math.min(350, p.temperature - 300));
      const h = Math.max(0, Math.min(90, p.holdTime));
      const m = Math.max(0, Math.min(5, p.modeIdx));
      const val = (t << 10) | (h << 3) | m;
      for (let b = 18; b >= 0; b--) {
        if (val & (1 << b)) buf[bit >> 3] |= (1 << (7 - (bit & 7)));
        bit++;
      }
    } else {
      bit += 19;
    }
  }

  // Encode curve data after main block
  let offset = mainSize;
  for (const p of profiles) {
    if (p && p.modeIdx === 5) {
      // Only include valid points (tempF >= 250), never pad
      const valid = (p.customCurve || []).filter(pt => pt.tempF >= 250);
      const n = Math.max(0, Math.min(6, valid.length));
      buf[offset++] = n;
      for (let j = 0; j < n; j++) {
        const packed = packCurvePoint(valid[j]);
        buf[offset++] = (packed >> 8) & 0xff;
        buf[offset++] = packed & 0xff;
      }
    }
  }

  return toB64(buf);
}

export interface DecodedProfile {
  slot: number;
  temperature: number;
  holdTime: number;
  modeIdx: number;
  customCurve?: CurvePoint[];
}

export function decodeProfiles(code: string): DecodedProfile[] {
  const buf = fromB64(code);
  if (buf.length < 12) throw new Error('Invalid code');
  const result: DecodedProfile[] = [];
  let bit = 0;

  // Decode main block first to get modeIdx for all profiles
  const modes: number[] = [];
  const temps: number[] = [];
  const holds: number[] = [];
  for (let i = 0; i < 5; i++) {
    let val = 0;
    for (let b = 0; b < 19; b++) {
      const byteIdx = bit >> 3;
      const bitIdx = 7 - (bit & 7);
      if (byteIdx < buf.length && (buf[byteIdx] & (1 << bitIdx))) {
        val |= (1 << (18 - b));
      }
      bit++;
    }
    temps.push((val >> 10) & 0x1FF);
    holds.push((val >> 3) & 0x7F);
    modes.push(val & 0x7);
  }

  // Count profiles with Custom mode to determine old vs new curve format
  const customCount = modes.filter(m => m === 5).length;
  const remaining = buf.length - MAIN_BLOCK_BYTES;
  // Old format: 12 bytes per Custom profile (6 fixed points)
  const legacyFormat = remaining === customCount * 12;

  // Read curve data blocks after main block
  let offset = MAIN_BLOCK_BYTES;
  for (let i = 0; i < 5; i++) {
    const t = temps[i];
    const h = holds[i];
    const m = modes[i];
    const hasData = t !== 0 || h !== 0 || m !== 0;
    let customCurve: CurvePoint[] | undefined;

    if (m === 5 && offset < buf.length) {
      let n: number;
      if (legacyFormat) {
        n = 6;
      } else {
        n = buf[offset++];
        if (n > 6) n = 6;
      }
      if (n > 0 && offset + n * 2 <= buf.length) {
        customCurve = [];
        for (let j = 0; j < n; j++) {
          const packed = (buf[offset] << 8) | buf[offset + 1];
          customCurve.push(unpackCurvePoint(packed));
          offset += 2;
        }
      }
    }

    if (hasData) {
      result.push({
        slot: i + 1,
        temperature: t + 300,
        holdTime: h,
        modeIdx: m,
        customCurve: customCurve && customCurve.length > 0 ? customCurve : undefined,
      });
    }
  }

  return result;
}

export function validateCurve(points: CurvePoint[]): CurvePoint[] {
  if (points.length === 0) return points;
  const result = points.map(p => ({
    tempF: Math.max(250, Math.min(650, p.tempF)),
    timeSecs: Math.max(0, Math.min(90, p.timeSecs)),
  }));
  for (let i = 0; i < result.length - 1; i++) {
    const dt = result[i + 1].timeSecs - result[i].timeSecs;
    if (dt <= 0) continue;
    const delta = result[i + 1].tempF - result[i].tempF;
    const rate = delta / dt;
    if (delta > 0 && rate > 10) {
      result[i + 1].tempF = Math.round(result[i].tempF + 10 * dt);
    } else if (delta < 0 && Math.abs(rate) > 3) {
      result[i + 1].tempF = Math.round(result[i].tempF - 3 * dt);
    }
  }
  return result;
}