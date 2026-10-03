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

/**
 * Reads the curve blocks that follow the 12-byte main block, returning one
 * entry per slot (0-4).
 *
 * There are two formats in the wild:
 *
 *   counted (current)  per Custom profile: [count][point]*count, 2 bytes/point
 *   legacy             per Custom profile: exactly 6 points, no count byte
 *
 * The old detection compared the tail length against `customCount * 12` and
 * called it legacy on a match. That collides: a counted tail is
 * `customCount + 2 * totalPoints` bytes, which equals `12 * customCount`
 * whenever `totalPoints = 5.5 * customCount` — two Custom profiles holding 5
 * and 6 points is 24 bytes either way. A real counted code then got read as
 * legacy, every subsequent byte was off by one, and the points came out as
 * noise like "117s 260°F" with a duration shorter than its own points.
 *
 * So: parse it as counted and require it to come out exactly right — every
 * count byte in range, the tail consumed to the last byte. Only if that fails
 * is it legacy. A legacy tail almost never passes, because its first byte is
 * the high half of a packed point (`(tempF - 250) >> 1`), which exceeds 6 for
 * anything above about 262°F.
 */
function readCurveBlocks(
  buf: Uint8Array,
  modes: number[],
): (CurvePoint[] | undefined)[] {
  const slots: number[] = [];
  modes.forEach((m, i) => { if (m === 5) slots.push(i); });

  const empty = (): (CurvePoint[] | undefined)[] => [...Array(5)];
  if (slots.length === 0) return empty();

  const pointAt = (off: number) =>
    unpackCurvePoint((buf[off] << 8) | buf[off + 1]);

  // --- counted, the format everything written since is in ---
  const counted = (): (CurvePoint[] | undefined)[] | null => {
    const out = empty();
    let off = MAIN_BLOCK_BYTES;
    for (const slot of slots) {
      if (off >= buf.length) return null;
      const n = buf[off++];
      if (n > 6 || off + n * 2 > buf.length) return null;
      const pts: CurvePoint[] = [];
      for (let j = 0; j < n; j++) {
        pts.push(pointAt(off));
        off += 2;
      }
      out[slot] = pts.length > 0 ? pts : undefined;
    }
    // Landing anywhere but the end means the shape was wrong and the numbers
    // only looked plausible by luck.
    return off === buf.length ? out : null;
  };

  // --- legacy, six fixed points and no counts ---
  const legacy = (): (CurvePoint[] | undefined)[] | null => {
    if (buf.length - MAIN_BLOCK_BYTES !== slots.length * 12) return null;
    const out = empty();
    let off = MAIN_BLOCK_BYTES;
    for (const slot of slots) {
      const pts: CurvePoint[] = [];
      for (let j = 0; j < 6; j++) {
        pts.push(pointAt(off));
        off += 2;
      }
      out[slot] = pts;
    }
    return out;
  };

  return counted() ?? legacy() ?? empty();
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

  const curves = readCurveBlocks(buf, modes);

  for (let i = 0; i < 5; i++) {
    const t = temps[i];
    const h = holds[i];
    const m = modes[i];
    const hasData = t !== 0 || h !== 0 || m !== 0;
    if (!hasData) continue;

    const customCurve = curves[i];
    result.push({
      slot: i + 1,
      temperature: t + 300,
      holdTime: h,
      modeIdx: m,
      customCurve: customCurve && customCurve.length > 0 ? customCurve : undefined,
    });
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