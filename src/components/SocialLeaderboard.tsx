import { useState, useEffect } from "react";
import SocialLoading from "./SocialLoading";
import {
  getLeaderboard,
  formatSeconds,
  formatRigs,
  WINDOW_LABELS,
  type BoardEntry,
  type BoardWindow,
  type BoardScope,
  FRESHNESS_LABELS,
} from "../services/socialLeaderboard";
import { formatError } from "../services/socialError";

// Widest span on the left, narrowest on the right: All time, This month,
// This week. Tab order follows the DOM, so this is also the read order.
const WINDOWS: BoardWindow[] = ["lifetime", "monthly", "weekly"];
const SCOPES: { key: BoardScope; label: string }[] = [
  { key: "global", label: "Global" },
  { key: "friends", label: "Friends" },
];

export default function SocialLeaderboard() {
  const [scope, setScope] = useState<BoardScope>("global");
  const [window_, setWindow] = useState<BoardWindow>("lifetime");
  const [rows, setRows] = useState<BoardEntry[]>([]);
  // Which rows are showing their per-rig split instead of the combined total.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    getLeaderboard(window_, scope)
      .then((r) => {
        if (cancelled) return;
        setRows(r);
        setExpanded(new Set());
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(formatError(e));
      })
      .finally(() => { if (!cancelled) setLoading(false); });

    return () => { cancelled = true; };
    // SocialView mounts one tab at a time, so coming back from Profile after a
    // sync remounts this and refetches. That is the whole refresh story now
    // that the sync button lives over there.
  }, [window_, scope]);

  return (
    <div className="social-pane">
      <div className="social-seg" role="tablist" aria-label="Leaderboard scope">
        {SCOPES.map((s) => (
          <button
            key={s.key}
            role="tab"
            aria-selected={scope === s.key}
            className={"social-seg-btn" + (scope === s.key ? " active" : "")}
            onClick={() => setScope(s.key)}
          >
            {s.label}
          </button>
        ))}
      </div>

      <div className="social-seg" role="tablist" aria-label="Time range">
        {WINDOWS.map((w) => (
          <button
            key={w}
            role="tab"
            aria-selected={window_ === w}
            className={"social-seg-btn" + (window_ === w ? " active" : "")}
            onClick={() => setWindow(w)}
          >
            {WINDOW_LABELS[w]}
          </button>
        ))}
      </div>

      {window_ !== "lifetime" && (
        <p className="social-gate-note">
          Counted from daily snapshots, so a rig bought second hand doesn&#39;t
          bring someone else&#39;s numbers with it. A rig counts from its first
          snapshot, so a new one fills in over its first week.
        </p>
      )}

      {error && <div className="social-error">{error}</div>}

      {loading ? (
        <SocialLoading label="Loading the board…" />
      ) : rows.length === 0 ? (
        <p className="social-gate-body">
          {scope === "friends"
            ? "No friends on the board yet. Add someone by code from your profile."
            : "Nothing here yet. Be the first."}
        </p>
      ) : (
        <ol className="social-board">
          {rows.map((r) => {
            const open = expanded.has(r.userId);
            // Only worth offering when there is actually something to split.
            const splittable = r.devices.length > 1;

            return (
              <li
                key={r.userId}
                className={"social-board-row" + (r.isMe ? " social-board-me" : "")}
              >
                <div className="social-board-main">
                  <span className="social-board-rank">
                    {/* How recent this person's numbers are, in the empty
                        space left of the rank. Colour only; the meaning is in
                        the tooltip and for screen readers. */}
                    {r.freshness && (
                      <span
                        className={`social-board-fresh social-board-fresh-${r.freshness}`}
                        title={FRESHNESS_LABELS[r.freshness]}
                        role="img"
                        aria-label={FRESHNESS_LABELS[r.freshness]}
                      />
                    )}
                    {r.rank}
                  </span>
                  <span className="social-board-name">
                    <span className="social-board-who">{r.name}</span>
                    {formatRigs(r.deviceTypes) && (
                      <span className="social-board-rigs">
                        {formatRigs(r.deviceTypes)}
                      </span>
                    )}
                  </span>

                  {/* Toggle sits inside the numbers, so the totals stay on
                      the right edge and line up with the per-rig rows that
                      open underneath them. */}
                  {splittable && (
                    <button
                      className="social-board-toggle"
                      aria-expanded={open}
                      onClick={() =>
                        setExpanded((prev) => {
                          const next = new Set(prev);
                          if (open) next.delete(r.userId);
                          else next.add(r.userId);
                          return next;
                        })
                      }
                    >
                      {open ? "Total" : "Per device"}
                    </button>
                  )}

                  {!open && (
                    <span className="social-board-stats">
                      <span className="social-board-cycles">{r.cycles}</span>
                      <span className="social-board-time">
                        {formatSeconds(r.seconds)}
                      </span>
                    </span>
                  )}
                </div>

                {open && (
                  <ul className="social-board-split">
                    {r.devices.map((d, i) => (
                      <li className="social-board-split-row" key={`${d.type}-${i}`}>
                        <span className="social-board-split-name">{d.label}</span>
                        <span className="social-board-stats">
                          <span className="social-board-cycles">{d.cycles}</span>
                          <span className="social-board-time">
                            {formatSeconds(d.seconds)}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
