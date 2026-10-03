import { useState, useEffect } from "react";
import { HEAT_MODES, HEAT_MODE_NAMES } from "../services/bluetooth";
import type { CurvePoint, DecodedProfile } from "../services/profileCodec";
import {
  listFriendDevices,
  timeAgo,
  RIG_LABEL,
  type FriendDevice,
} from "../services/socialProfiles";
import CurvePreview from "./CurvePreview";
import SocialLoading from "./SocialLoading";
import { formatSeconds } from "../services/socialLeaderboard";
import { formatError } from "../services/socialError";
import { profileLabel, profileNameOf, type ProfileNames } from "../profileNames";

export type ImportFn = (
  profile: number,
  temp: number,
  mode: number,
  holdTime: number,
  customCurve?: CurvePoint[],
) => Promise<boolean>;

interface Props {
  /** Limit to one friend. Omit to show everyone's. */
  friendId?: string;
  friendName?: string;
  onBack: () => void;
  onImport?: ImportFn;
  deviceConnected: boolean;
  deviceType: "switch2" | "switchgo" | null;
  /**
   * Your own names for the connected rig's profiles. The Copy into buttons
   * use them, since what matters there is which of YOUR profiles is about to
   * be overwritten.
   */
  myProfileNames?: ProfileNames | null;
}

const SLOTS = [1, 2, 3, 4, 5];

export default function SocialFriendProfiles({
  friendId,
  friendName,
  onBack,
  onImport,
  deviceConnected,
  deviceType,
  myProfileNames = null,
}: Props) {
  const [devices, setDevices] = useState<FriendDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Which rigs are expanded. Someone with a Switch 2 and a Go gets two full
  // profile lists otherwise, and the second one is off the bottom of a phone
  // before you know it exists.
  const [openRigs, setOpenRigs] = useState<Set<string>>(new Set());

  // Which row is asking "into which of my slots?"
  const [picking, setPicking] = useState<string | null>(null);
  const [busySlot, setBusySlot] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listFriendDevices()
      .then((d) => {
        if (cancelled) return;
        const list = friendId ? d.filter((x) => x.ownerId === friendId) : d;
        setDevices(list);
        // One rig means there is nothing to scroll past, so skip the click.
        setOpenRigs(list.length === 1 ? new Set([list[0].deviceId]) : new Set());
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(formatError(e));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [friendId]);

  const toggleRig = (id: string) =>
    setOpenRigs((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const copyInto = async (
    key: string,
    p: DecodedProfile,
    targetSlot: number,
  ) => {
    if (!onImport) return;
    setBusySlot(key);
    setError(null);
    try {
      const mode = HEAT_MODES[p.modeIdx] ?? 0xa1;
      const ok = await onImport(
        targetSlot,
        p.temperature,
        mode,
        p.holdTime,
        p.modeIdx === 5 ? p.customCurve : undefined,
      );
      if (ok) {
        setDone(key);
        window.setTimeout(() => setDone(null), 2200);
      } else {
        setError("The device didn't confirm the write. Try again.");
      }
    } catch (e) {
      setError(formatError(e));
    } finally {
      setBusySlot(null);
      setPicking(null);
    }
  };

  return (
    <div className="social-pane">
      <button className="social-back" onClick={onBack}>&#8592; Back</button>

      <h2 className="social-gate-title">
        {friendName ? `${friendName}'s rigs` : "Friends' rigs"}
      </h2>

      {error && <div className="social-error">{error}</div>}

      {loading ? (
        <SocialLoading label="Loading rigs…" />
      ) : devices.length === 0 ? (
        <p className="social-gate-body">
          Nothing shared yet. They need Social on, profile publishing enabled,
          and a rig connected at least once.
        </p>
      ) : (
        devices.map((d) => {
          const stamp = timeAgo(d.updatedAt);
          const mismatch = deviceConnected && deviceType !== null && deviceType !== d.deviceType;

          const open = openRigs.has(d.deviceId);

          return (
            <section className="social-section social-rig" key={d.deviceId}>
              {/* Per-rig totals sit in the header, so a closed rig still
                  answers "which one is doing the work" — the leaderboard only
                  ever shows the two added together. */}
              <button
                className="social-rig-head"
                aria-expanded={open}
                onClick={() => toggleRig(d.deviceId)}
              >
                <span className={"social-rig-caret" + (open ? " open" : "")}>
                  &#9662;
                </span>
                <span className="social-rig-headings">
                  <span className="social-rig-title">
                    {friendId ? "" : `${d.ownerName} \u00b7 `}
                    {d.nickname || RIG_LABEL[d.deviceType]}
                  </span>
                  <span className="social-rig-sub">
                    {d.totalCycles} cycles &middot; {formatSeconds(d.totalSeconds)}
                    {stamp ? ` \u00b7 ${stamp}` : ""}
                  </span>
                </span>
              </button>

              <div className="social-rig-body" hidden={!open}>

                {mismatch && (
                  <p className="social-warn">
                    This is a {RIG_LABEL[d.deviceType]} and you&#39;re on a{" "}
                    {RIG_LABEL[deviceType]}. Copying still works, but the settings
                    were dialled in for different hardware.
                  </p>
                )}

                {d.decodeError ? (
                  <p className="social-gate-note">
                    Couldn&#39;t read this one ({d.decodeError}). It was probably
                    shared by an older version of the app.
                  </p>
                ) : (
                  <ul className="social-profiles">
                    {d.profiles.map((p) => {
                      const key = `${d.deviceId}:${p.slot}`;
                      const modeByte = HEAT_MODES[p.modeIdx] ?? 0xa1;
                      // A Custom profile's temperature and hold time are only its
                      // first point and its length, so printing them the way a
                      // built-in mode is printed says almost nothing about the
                      // shape. Print the points instead.
                      // Sorted here too, so the printed points read in the
                      // same order the graph draws them.
                      const custom = p.modeIdx === 5 && p.customCurve?.length
                        ? [...p.customCurve].sort((a, b) => a.timeSecs - b.timeSecs)
                        : undefined;
                      const runsFor = custom?.length
                        ? custom[custom.length - 1].timeSecs
                        : p.holdTime;
                      return (
                        <li className="social-profile-row" key={key}>
                          <div className="social-profile-head">
                            {/* Their name for the profile where they gave it
                                one, otherwise "Profile 3". The server leaves
                                the names out entirely when they have the
                                switch off, so this can't show what they hid. */}
                            <span className="social-profile-titles">
                              <span
                                className={
                                  "social-profile-name" +
                                  (profileNameOf(d.profileNames, p.slot) ? "" : " unnamed")
                                }
                              >
                                {profileLabel(d.profileNames, p.slot)}
                              </span>
                              <span className="social-profile-meta">
                                {custom?.length
                                  ? `Custom \u00b7 ${custom.length} point${custom.length === 1 ? "" : "s"} \u00b7 ${runsFor}s`
                                  : `${p.temperature}\u00b0F \u00b7 ${p.holdTime}s \u00b7 ${HEAT_MODE_NAMES[modeByte] ?? "Steady"}`}
                              </span>
                            </span>
                            {done === key ? (
                              <span className="social-profile-done">Copied</span>
                            ) : (
                              <button
                                className="social-mini-btn"
                                disabled={!deviceConnected || busySlot === key}
                                onClick={() =>
                                  setPicking(picking === key ? null : key)
                                }
                              >
                                {busySlot === key
                                  ? "…"
                                  : !deviceConnected
                                    ? "Connect first"
                                    : "Copy"}
                              </button>
                            )}
                          </div>

                          <CurvePreview
                            mode={modeByte}
                            tempF={p.temperature}
                            holdSecs={p.holdTime}
                            customCurve={p.customCurve}
                            height={72}
                            compact
                          />

                          {/* The graph alone loses the exact numbers, and a
                              custom curve is nothing but exact numbers. */}
                          {custom && custom.length > 0 && (
                            <ol className="social-curve-points">
                              {custom.map((pt, i) => (
                                <li className="social-curve-point" key={i}>
                                  <span className="social-curve-at">{pt.timeSecs}s</span>
                                  <span className="social-curve-temp">
                                    {pt.tempF}&deg;F
                                  </span>
                                </li>
                              ))}
                            </ol>
                          )}

                          {picking === key && (
                            <div className="social-slot-pick">
                              <span className="social-slot-label">Copy into</span>
                              {SLOTS.map((s) => {
                                const mine = profileNameOf(myProfileNames, s);
                                return (
                                  <button
                                    key={s}
                                    className={
                                      "social-slot-btn" + (mine ? " social-slot-named" : "")
                                    }
                                    title={mine ? `Profile ${s}: ${mine}` : `Profile ${s}`}
                                    disabled={busySlot === key}
                                    onClick={() => copyInto(key, p, s)}
                                  >
                                    {s}
                                    {mine && <span className="social-slot-name">{mine}</span>}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </section>
          );
        })
      )}
    </div>
  );
}
