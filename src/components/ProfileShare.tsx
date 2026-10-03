import { useState, useCallback } from "react";
import { HEAT_MODES } from "../services/bluetooth";
import { encodeProfiles, decodeProfiles, validateCurve } from "../services/profileCodec";
import type { DecodedProfile, CurvePoint } from "../services/profileCodec";
import { selectAllProps } from "../inputHelpers";

interface Props {
  isOpen: boolean;
  onClose: () => void;
  profileTemps: Record<number, number>;
  profileModes: Record<number, number>;
  profileHoldTimes: Record<number, number>;
  profileCustomCurves?: Record<number, CurvePoint[]>;
  useCelsius?: boolean;
  onImport: (profile: number, temp: number, mode: number, holdTime: number, customCurve?: CurvePoint[], onStatus?: (msg: string) => void) => Promise<boolean>;
}

type Tab = "export" | "import";

const MODE_NAMES: Record<number, string> = {
  0xa1: "Steady", 0xb1: "Ascent", 0xc1: "Descent",
  0xd1: "Valley", 0xe1: "Hill", 0xf1: "Custom",
};

function fToC(f: number): number {
  return Math.round((f - 32) * 5 / 9);
}

function curveSummary(curve: CurvePoint[] | undefined, celsius?: boolean): string {
  if (!curve || curve.length === 0) return "";
  const unit = celsius ? "°C" : "°F";
  return curve
    .filter(p => p.tempF >= 250 && p.timeSecs >= 0)
    .map(p => `${celsius ? fToC(p.tempF) : p.tempF}${unit}/${p.timeSecs}s`)
    .join(", ");
}

export default function ProfileShare({ isOpen, onClose, profileTemps, profileModes, profileHoldTimes, profileCustomCurves, useCelsius, onImport }: Props) {
  const [tab, setTab] = useState<Tab>("export");
  const [selected, setSelected] = useState<Record<number, boolean>>({ 1: true, 2: true, 3: true, 4: true, 5: true });
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const [importCode, setImportCode] = useState("");
  const [importResult, setImportResult] = useState<DecodedProfile[] | null>(null);
  const [importError, setImportError] = useState("");
  const [importSelected, setImportSelected] = useState<Record<number, boolean>>({});
  const [importTargets, setImportTargets] = useState<Record<number, number>>({});
  const [importing, setImporting] = useState(false);
  const [importStatus, setImportStatus] = useState("");
  const [importStep, setImportStep] = useState(0);
  const [importDone, setImportDone] = useState(false);

  const toggleProfile = useCallback((slot: number) => {
    setSelected(prev => ({ ...prev, [slot]: !prev[slot] }));
  }, []);

  const generateCode = useCallback(() => {
    const profiles: ({ temperature: number; holdTime: number; modeIdx: number; customCurve?: CurvePoint[] } | null)[] = [];
    for (let i = 1; i <= 5; i++) {
      if (selected[i]) {
        const temp = profileTemps[i] ?? 500;
        const hold = profileHoldTimes[i] ?? 30;
        const modeHex = profileModes[i] ?? 0xa1;
        const modeIdx = HEAT_MODES.indexOf(modeHex as typeof HEAT_MODES[number]);
        const customCurve = modeIdx === 5 ? (profileCustomCurves?.[i] || undefined) : undefined;
        profiles.push({ temperature: temp, holdTime: hold, modeIdx: Math.max(0, modeIdx), customCurve });
      } else {
        profiles.push(null);
      }
    }
    setCode(encodeProfiles(profiles));
  }, [selected, profileTemps, profileHoldTimes, profileModes, profileCustomCurves]);

  const copyCode = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = code;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  }, [code]);

  const previewImport = useCallback(() => {
    setImportError("");
    setImportResult(null);
    try {
      const decoded = decodeProfiles(importCode.trim());
      if (decoded.length === 0) {
        setImportError("No profiles found in this code");
        return;
      }
      setImportResult(decoded);
      const sel: Record<number, boolean> = {};
      const targets: Record<number, number> = {};
      for (const p of decoded) {
        sel[p.slot] = true;
        targets[p.slot] = p.slot;
      }
      setImportSelected(sel);
      setImportTargets(targets);
      setImportDone(false);
    } catch {
      setImportError("Invalid code — check it was copied correctly");
    }
  }, [importCode]);

  const toggleImportProfile = useCallback((slot: number) => {
    setImportSelected(prev => ({ ...prev, [slot]: !prev[slot] }));
  }, []);

  const setImportTarget = useCallback((fromSlot: number, targetSlot: number) => {
    setImportTargets(prev => ({ ...prev, [fromSlot]: targetSlot }));
  }, []);

  const doImport = useCallback(async () => {
    if (!importResult) return;
    setImporting(true);
    setImportStatus("");
    setImportStep(0);
    const selectedProfiles = importResult.filter(p => importSelected[p.slot]);
    for (const p of selectedProfiles) {
      const target = importTargets[p.slot] ?? p.slot;
      if (target < 1 || target > 5) continue;
      const modeHex = HEAT_MODES[p.modeIdx] ?? 0xa1;
      const curve = (p.modeIdx === 5 && p.customCurve) ? validateCurve(p.customCurve) : undefined;
      const idx = selectedProfiles.indexOf(p);
      setImportStep(idx);
      await onImport(target, p.temperature, modeHex, p.holdTime, curve, setImportStatus);
      setImportStep(idx + 1);
    }
    setImporting(false);
    setImportDone(true);
  }, [importResult, importSelected, importTargets, onImport]);

  if (!isOpen) return null;

  const selectedProfiles = importResult?.filter(p => importSelected[p.slot]) ?? [];
  const selectedCount = selectedProfiles.length;

  return (
    <div className="disclaimer-overlay" onClick={onClose}>
      <div className="disclaimer-box profile-share-box" onClick={e => e.stopPropagation()}>
        <div className="profile-share-tabs">
          <button className={`profile-share-tab${tab === "export" ? " active" : ""}`}
            onClick={() => setTab("export")}>Export</button>
          <button className={`profile-share-tab${tab === "import" ? " active" : ""}`}
            onClick={() => setTab("import")}>Import</button>
        </div>

        {tab === "export" ? (
          <div className="profile-share-content">
            <div className="profile-share-label">Select profiles to export:</div>
            <div className="profile-share-slots">
              {[1, 2, 3, 4, 5].map(slot => {
                const temp = profileTemps[slot] ?? 500;
                const modeHex = profileModes[slot] ?? 0xa1;
                const modeName = MODE_NAMES[modeHex] ?? "Steady";
                const hold = profileHoldTimes[slot] ?? 30;
                const curve = modeHex === 0xf1 ? (profileCustomCurves?.[slot] || undefined) : undefined;
                const summary = curveSummary(curve, useCelsius);
                const unit = useCelsius ? "°C" : "°F";
                return (
                  <label key={slot} className={`profile-share-slot${selected[slot] ? " checked" : ""}`}>
                    <input type="checkbox" checked={!!selected[slot]}
                      onChange={() => toggleProfile(slot)} />
                    <span className="profile-share-slot-info">
                      <span className="profile-share-slot-num">P{slot}</span>
                      <span className="profile-share-slot-detail">
                        {useCelsius ? fToC(temp) : temp}{unit} · {modeName}{summary ? ` [${summary}]` : ""} · {hold}s
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
            <button className="disclaimer-btn profile-share-gen" onClick={generateCode}>
              Generate Code
            </button>
            {code && (
              <div className="profile-share-code-row">
                <input type="text" className="profile-share-code-input" readOnly value={code}
                  onClick={e => (e.target as HTMLInputElement).select()} />
                <button className="profile-share-copy-btn" onClick={copyCode}>
                  {copied ? "Copied!" : "Copy"}
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="profile-share-content">
            <div className="profile-share-label">Paste a profile code:</div>
            <div className="profile-share-import-row">
              <input type="text" className="profile-share-code-input" value={importCode}
                {...selectAllProps}
                onChange={e => setImportCode(e.target.value)}
                placeholder="Paste code here..." />
              <button className="disclaimer-btn" onClick={previewImport}>Preview</button>
            </div>
            {importError && <div className="profile-share-error">{importError}</div>}
            {importResult && (
              <div className="profile-share-import-preview">
                <div className="profile-share-label">Profiles found:</div>
                {importResult.map(p => {
                  const summary = p.modeIdx === 5 ? curveSummary(p.customCurve, useCelsius) : "";
                  const unit = useCelsius ? "°C" : "°F";
                  return (
                    <div key={p.slot} className="profile-share-import-item">
                      <label className="profile-share-slot checked">
                        <input type="checkbox" checked={!!importSelected[p.slot]}
                          onChange={() => toggleImportProfile(p.slot)} />
                        <span className="profile-share-slot-info">
                          <span className="profile-share-slot-num">P{p.slot}</span>
                          <span className="profile-share-slot-detail">
                            {useCelsius ? fToC(p.temperature) : p.temperature}{unit} · {MODE_NAMES[HEAT_MODES[p.modeIdx]] ?? "Steady"}{summary ? ` [${summary}]` : ""} · {p.holdTime}s
                          </span>
                        </span>
                      </label>
                      {importSelected[p.slot] && (
                        <div className="profile-share-target-row">
                          <span className="profile-share-target-label">Save to slot:</span>
                          <select className="profile-share-target-select"
                            value={importTargets[p.slot] ?? p.slot}
                            onChange={e => setImportTarget(p.slot, parseInt(e.target.value))}>
                            {[1, 2, 3, 4, 5].map(s => (
                              <option key={s} value={s}>P{s}</option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  );
                })}
                {!importing && !importDone && (
                  <button className="disclaimer-btn profile-share-import-btn"
                    onClick={doImport}>Import</button>
                )}
                {importing && (
                  <div className="profile-share-importing">
                    <div className="profiles-loading-title">Importing Profiles</div>
                    <div className="profiles-loading-bar-track">
                      <div className="profiles-loading-bar-fill"
                        style={{ width: selectedCount > 0 ? `${(importStep / selectedCount) * 100}%` : '0%' }} />
                    </div>
                    <div className="profiles-loading-count">
                      {importStep > 0 ? `${importStep} / ${selectedCount}` : ''}
                    </div>
                    {importStatus && <div className="profile-share-import-sub">{importStatus}</div>}
                  </div>
                )}
                {importDone && <div className="profile-share-done">Done</div>}
              </div>
            )}
          </div>
        )}
        <button className="disclaimer-btn profile-share-close-btn" onClick={onClose}>Cancel</button>
      </div>
    </div>
  );
}