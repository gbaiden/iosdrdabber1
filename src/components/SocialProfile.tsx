import { useState, useEffect, useCallback } from "react";
import { useCooldown } from "../hooks/useCooldown";
import {
  setPrivacy,
  signOutHere,
  deleteAccount,
  getStoredRecoveryCode,
  type SocialIdentity,
} from "../services/socialAuth";
import {
  listFriends,
  requestFriend,
  acceptFriend,
  unfriend,
  type FriendLists,
} from "../services/socialFriends";
import {
  getNameRequest,
  requestName,
  checkName,
  type NameRequest,
} from "../services/socialNames";
import { clearSyncState } from "../services/socialSync";
import {
  listDevices,
  renameSlot,
  removeSlot,
  type DeviceSlot,
} from "../services/socialDevices";
import { RIG_LABEL, timeAgo } from "../services/socialProfiles";
import { isHalloweenSeason } from "../halloween";
import { triggerSpooky } from "./SpookySkeleton";
import { formatSeconds } from "../services/socialLeaderboard";
import SocialFriendProfiles, { type ImportFn } from "./SocialFriendProfiles";
import SocialLoading from "./SocialLoading";
import SocialRemote from "./SocialRemote";
import SocialPrivacyToggles, { type PrivacyPatch } from "./SocialPrivacyToggles";
import { formatError } from "../services/socialError";
import type { ProfileNames } from "../profileNames";

interface Props {
  identity: SocialIdentity;
  onIdentityChange: (next: SocialIdentity) => void;
  onSignedOut: () => void;
  onImport?: ImportFn;
  /** Pushes this device's profiles and stats up now, skipping the throttles. */
  onSyncNow?: () => Promise<void>;
  /** Rewrites stored stats from the connected rig, keeping history. */
  onRepairStats?: (slotId: string) => Promise<void>;
  deviceConnected: boolean;
  deviceType: "switch2" | "switchgo" | null;
  /** Your names for the connected rig's profiles, for the Copy into picker. */
  myProfileNames?: ProfileNames | null;
}

const EMPTY: FriendLists = { friends: [], incoming: [], outgoing: [] };

type Section = "account" | "rigs" | "friends" | "advanced";
const SECTIONS: { key: Section; label: string }[] = [
  { key: "account", label: "Account" },
  { key: "rigs", label: "Rigs & Sync" },
  { key: "friends", label: "Friends" },
  { key: "advanced", label: "Advanced" },
];

export default function SocialProfile({
  identity,
  onIdentityChange,
  onSignedOut,
  onImport,
  onSyncNow,
  onRepairStats,
  deviceConnected,
  deviceType,
  myProfileNames = null,
}: Props) {
  // Set when you tap Profiles on a friend; swaps this pane for theirs.
  const [viewing, setViewing] = useState<{ id: string; name: string } | null>(null);
  // Which part of the profile is showing. Always opens on Account; not
  // remembered between visits. Survives opening a friend's profiles and
  // coming back, since that only swaps the pane, it doesn't unmount this.
  const [section, setSection] = useState<Section>("account");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [friends, setFriends] = useState<FriendLists>(EMPTY);
  const [codeInput, setCodeInput] = useState("");
  // Halloween easter egg: "SPOOKY" isn't a friend code, it's a skeleton.
  const isSpooky = codeInput.trim() === "SPOOKY" && isHalloweenSeason();

  const [nameRequest, setNameRequest] = useState<NameRequest | null>(null);
  const [nameInput, setNameInput] = useState("");

  const [devices, setDevices] = useState<DeviceSlot[]>([]);
  // Distinct from `busy`: this is the very first fetch, before which the empty
  // states below would otherwise claim you have no friends and no rigs.
  const [loading, setLoading] = useState(true);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameInput, setRenameInput] = useState("");
  // Remove destroys numbers that cannot be recovered, so it never fires
  // straight off a tap.
  const [confirming, setConfirming] = useState<string | null>(null);

  const [confirmDelete, setConfirmDelete] = useState(false);
  // Which thing was just copied, so two Copy buttons don't both say "Copied".
  const [copied, setCopied] = useState<"friend" | "recovery" | null>(null);
  const [showRecovery, setShowRecovery] = useState(false);

  const storedCode = getStoredRecoveryCode();

  const run = useCallback((fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    fn()
      .catch((e: unknown) => setError(formatError(e)))
      .finally(() => setBusy(false));
  }, []);

  // Three separate reads, because the things that change them are separate.
  // Accepting a friend request has no bearing on your rigs, and renaming a rig
  // has none on your friends; one combined refresh made every action pay for
  // all three.
  const loadFriends = useCallback(async () => {
    setFriends(await listFriends());
  }, []);

  const loadDevices = useCallback(async () => {
    setDevices(await listDevices());
  }, []);

  /** Everything at once. Only the first paint needs this. */
  const refreshAll = useCallback(async () => {
    const [f, n, d] = await Promise.all([
      listFriends(),
      getNameRequest(),
      listDevices(),
    ]);
    setFriends(f);
    setNameRequest(n);
    setDevices(d);
  }, []);

  useEffect(() => {
    let cancelled = false;
    refreshAll()
      .catch((e: unknown) => {
        if (!cancelled) setError(formatError(e));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [refreshAll]);

  // Nothing here pushes to the client, so an incoming friend request only
  // turns up when something asks. This is that something, and it asks about
  // friends and nothing else: your rigs and an approved display name are
  // picked up on the next full load, which is any time this tab is reopened.
  const cooldown = useCooldown(10);
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = useCallback(async () => {
    if (cooldown.cooling) return;
    setRefreshing(true);
    setError(null);
    try {
      await loadFriends();
      cooldown.start();
    } catch (e) {
      setError(formatError(e));
    } finally {
      setRefreshing(false);
    }
  }, [loadFriends, cooldown]);

  // Same call the leaderboard's Update button makes. Here it is framed as
  // publishing profiles, because that is what a friend sees change.
  const syncCooldown = useCooldown(10);
  const [syncing, setSyncing] = useState(false);

  const flash = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 2500);
  };

  const handleSyncProfiles = async () => {
    if (!onSyncNow || syncCooldown.cooling) return;
    setSyncing(true);
    setError(null);
    try {
      await onSyncNow();
      syncCooldown.start();
      flash("Sent up. The board will show it next time you open it.");
    } catch (e) {
      setError(formatError(e));
    } finally {
      setSyncing(false);
    }
  };

  // Overwrites one rig's stored numbers with the rig's own, which fixes a slot
  // that picked up the wrong stats. Weekly and monthly history stays. Only
  // works on the rig that's connected; the service checks it's the same slot.
  const [repairing, setRepairing] = useState<string | null>(null);

  const handleRepairStats = async (slotId: string) => {
    if (!onRepairStats) return;
    setRepairing(slotId);
    setError(null);
    try {
      await onRepairStats(slotId);
      clearSyncState({ keepClaims: true });
      await loadDevices();
      flash("Stats fixed from your rig.");
    } catch (e) {
      setError(formatError(e));
    } finally {
      setRepairing(null);
    }
  };

  const handleAddFriend = () => {
    if (isSpooky) {
      setCodeInput("");
      triggerSpooky();
      return;
    }
    return run(async () => {
      const name = await requestFriend(codeInput);
      setCodeInput("");
      await loadFriends();
      flash(`Request sent to ${name}.`);
    });
  };

  const handleAccept = (id: string) =>
    run(async () => {
      await acceptFriend(id);
      await loadFriends();
    });

  const handleRemove = (id: string) =>
    run(async () => {
      await unfriend(id);
      await loadFriends();
    });

  const handleRequestName = () =>
    run(async () => {
      const saved = await requestName(nameInput);
      setNameRequest(saved);
      setNameInput("");
      flash("Sent for review.");
    });

  const handleRename = (id: string) =>
    run(async () => {
      await renameSlot(id, renameInput);
      setRenaming(null);
      setRenameInput("");
      await loadDevices();
    });

  // syncDevice skips an upload whose payload matches the last one it sent.
  // Without clearing that, a rig would reconnect into a fresh empty slot and
  // then decline to fill it, because nothing about the RIG had changed.
  const handleRemoveDevice = (id: string) =>
    run(async () => {
      await removeSlot(id);
      setConfirming(null);
      clearSyncState();
      await loadDevices();
      flash("Removed. Reconnect the rig to start it over.");
    });

  const handleToggle = (patch: PrivacyPatch) =>
    run(async () => {
      onIdentityChange(await setPrivacy(patch));
    });

  const handleSignOut = () =>
    run(async () => {
      await signOutHere();
      clearSyncState();
      onSignedOut();
    });

  const handleDelete = () =>
    run(async () => {
      await deleteAccount();
      clearSyncState();
      onSignedOut();
    });

  const copy = async (text: string, what: "friend" | "recovery") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      window.setTimeout(() => setCopied(null), 1800);
    } catch {
      // Clipboard access is refused outside a secure context and on some
      // in-app browsers. The code is selectable, so say that rather than
      // failing silently.
      setError("Couldn't copy. Select it and copy by hand.");
    }
  };

  if (viewing) {
    return (
      <SocialFriendProfiles
        friendId={viewing.id}
        friendName={viewing.name}
        onBack={() => setViewing(null)}
        onImport={onImport}
        deviceConnected={deviceConnected}
        deviceType={deviceType}
        myProfileNames={myProfileNames}
      />
    );
  }

  const nameProblem = nameInput ? checkName(nameInput) : null;
  const canRequestName = Boolean(nameInput.trim()) && !nameProblem && !busy;

  return (
    <div className="social-pane">
      {error && <div className="social-error">{error}</div>}
      {notice && <div className="social-notice">{notice}</div>}

      {/* -------------------------------------------------------- identity */}
      <h2 className="social-gate-title">{identity.displayName}</h2>

      {/* -------------------------------------------------------- sections */}
      {/* Same control as the leaderboard's Global / Friends. The badge is
          waiting friend requests, so they aren't missed from another section. */}
      <div className="social-seg" role="tablist" aria-label="Profile sections">
        {SECTIONS.map((t) => {
          const waiting = t.key === "friends" && !loading ? friends.incoming.length : 0;
          return (
            <button
              key={t.key}
              role="tab"
              aria-selected={section === t.key}
              className={"social-seg-btn" + (section === t.key ? " active" : "")}
              onClick={() => setSection(t.key)}
            >
              {t.label}
              {waiting > 0 && (
                <span
                  className="social-seg-badge"
                  aria-label={`${waiting} friend request${waiting === 1 ? "" : "s"}`}
                >
                  {waiting}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {section === "account" && (
        <>
        {/* ---------------------------------------------------- name request */}
        <section className="social-section">
          <h3 className="social-section-title">Display name</h3>

          {identity.hasApprovedName ? (
            <p className="social-gate-note">
              Your name is approved. Request a different one below to change it.
            </p>
          ) : nameRequest?.status === "pending" ? (
            <p className="social-gate-note">
              &ldquo;{nameRequest.requestedName}&rdquo; is waiting for review.
              You&#39;ll keep showing as {identity.displayName} until it&#39;s approved.
            </p>
          ) : nameRequest?.status === "rejected" ? (
            <p className="social-gate-note">
              &ldquo;{nameRequest.requestedName}&rdquo; wasn&#39;t approved
              {nameRequest.rejectReason ? `: ${nameRequest.rejectReason}` : "."} Try
              another.
            </p>
          ) : (
            <p className="social-gate-note">
              Names are reviewed by hand before they show up anywhere.
            </p>
          )}

          <div className="social-inline-form">
            <input
              className="social-text-input"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value.slice(0, 20))}
              placeholder="Pick a name"
              maxLength={20}
              disabled={busy}
              autoCorrect="off"
              spellCheck={false}
            />
            <button
              className="social-inline-btn"
              onClick={handleRequestName}
              disabled={!canRequestName}
            >
              Request
            </button>
          </div>
          {nameProblem && <span className="social-field-error">{nameProblem}</span>}
        </section>

        {/* --------------------------------------------------------- privacy */}
        <section className="social-section">
          <h3 className="social-section-title">Privacy</h3>

          <SocialPrivacyToggles
            identity={identity}
            disabled={busy}
            onChange={handleToggle}
          />
        </section>

        {/* -------------------------------------------------------- recovery */}
        {storedCode && (
          <section className="social-section">
            <h3 className="social-section-title">Recovery code</h3>

            {/* Hidden until asked for. This is the whole account in 20
                characters, and the profile screen is the one someone is most
                likely to be showing a friend or screen sharing. */}
            <div className="social-code-display">
              {showRecovery ? storedCode : storedCode.replace(/[^-]/g, "\u2022")}
            </div>

            <div className="social-code-actions">
              <button
                className="social-link-btn"
                onClick={() => setShowRecovery((v) => !v)}
              >
                {showRecovery ? "Hide" : "Show"}
              </button>
              <button
                className="social-link-btn"
                onClick={() => copy(storedCode, "recovery")}
              >
                {copied === "recovery" ? "Copied" : "Copy"}
              </button>
            </div>

            <p className="social-gate-note">
              The only way back in on another phone. There&#39;s no email to reset it.
            </p>
          </section>
        )}

        {/* ------------------------------------------------------------ danger */}
        <section className="social-section">
          <button
            className="social-gate-btn social-gate-btn-quiet"
            onClick={handleSignOut}
            disabled={busy}
          >
            Sign out this device
          </button>

          {!confirmDelete ? (
            <button
              className="social-link-btn social-link-danger"
              onClick={() => setConfirmDelete(true)}
              disabled={busy}
            >
              Delete my account
            </button>
          ) : (
            <div className="social-danger-box">
              <p className="social-gate-body">
                This erases your profile, devices, stats, friends and leaderboard
                entries everywhere. It cannot be undone.
              </p>
              <button
                className="social-gate-btn social-gate-btn-danger"
                onClick={handleDelete}
                disabled={busy}
              >
                {busy ? "Deleting…" : "Yes, delete everything"}
              </button>
              <button
                className="social-link-btn"
                onClick={() => setConfirmDelete(false)}
                disabled={busy}
              >
                Cancel
              </button>
            </div>
          )}
        </section>
        </>
      )}

      {section === "rigs" && (
        <>
        {/* ------------------------------------------------------- publish now */}
        {/* One button, not two. Stats and profiles go up in the same write, so
            separate "update stats" and "sync profiles" buttons were the same
            call wearing different labels. */}
        <section className="social-section">
          <h3 className="social-section-title">Sync</h3>
          <p className="social-gate-note">
            Your stats and profiles go up on their own while a rig is connected.
            This pushes whatever is on the rig right now.
          </p>
          <button
            className="social-gate-btn"
            onClick={handleSyncProfiles}
            disabled={!onSyncNow || !deviceConnected || syncing || syncCooldown.cooling}
          >
            {syncing
              ? "Updating\u2026"
              : syncCooldown.cooling
                ? `Wait ${syncCooldown.remaining}s`
                : !deviceConnected
                  ? "Connect a rig first"
                  : "Update my stats and profiles"}
          </button>
        </section>

        {/* ------------------------------------------------------------ rigs */}
        <section className="social-section">
          <h3 className="social-section-title">Your rigs</h3>

          {loading ? (
            <SocialLoading label="Loading your rigs\u2026" />
          ) : devices.length === 0 ? (
            <p className="social-gate-note">
              Nothing here yet. Connect a rig and it appears after the first sync.
            </p>
          ) : (
            <ul className="social-list">
              {devices.map((d) => {
                const stamp = timeAgo(d.profilesUpdatedAt);
                const confirm = confirming === d.id;
                const isThisType = deviceConnected && deviceType === d.deviceType;

                return (
                  <li key={d.id} className="social-device">
                    {renaming === d.id ? (
                      <div className="social-inline-form">
                        <input
                          className="social-text-input"
                          value={renameInput}
                          onChange={(e) => setRenameInput(e.target.value.slice(0, 40))}
                          placeholder={RIG_LABEL[d.deviceType]}
                          maxLength={40}
                          disabled={busy}
                          autoFocus
                        />
                        {identity.showDeviceNames && (
                          <span className="social-field-error">
                            Friends can see this
                          </span>
                        )}
                        <button
                          className="social-inline-btn"
                          onClick={() => handleRename(d.id)}
                          disabled={busy}
                        >
                          Save
                        </button>
                        <button
                          className="social-mini-btn social-mini-quiet"
                          onClick={() => setRenaming(null)}
                          disabled={busy}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <>
                        <span className="social-device-name">
                          {d.nickname || RIG_LABEL[d.deviceType]}
                          {d.nickname && (
                            <span className="social-device-kind">
                              {RIG_LABEL[d.deviceType]}
                            </span>
                          )}
                        </span>

                        <span className="social-device-meta">
                          {d.totalCycles} cycles &middot; {formatSeconds(d.totalSeconds)}
                          {stamp ? ` \u00b7 synced ${stamp}` : " \u00b7 never synced"}
                        </span>

                        {confirm ? (
                          <div className="social-danger-box">
                            <p className="social-gate-body">
                              Deletes this rig&#39;s stats, its daily history and the profiles your friends can see. It can&#39;t be undone.
                            </p>
                            <div className="social-device-actions">
                              <button
                                className="social-mini-btn social-mini-danger"
                                onClick={() => handleRemoveDevice(d.id)}
                                disabled={busy}
                              >
                                {busy ? "Working\u2026" : "Yes, remove it"}
                              </button>
                              <button
                                className="social-mini-btn social-mini-quiet"
                                onClick={() => setConfirming(null)}
                                disabled={busy}
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="social-device-actions">
                            <button
                              className="social-mini-btn social-mini-quiet"
                              disabled={busy}
                              onClick={() => {
                                setRenaming(d.id);
                                setRenameInput(d.nickname ?? "");
                              }}
                            >
                              Rename
                            </button>
                            <button
                              className="social-mini-btn"
                              disabled={!onRepairStats || !isThisType || busy || repairing !== null}
                              title={isThisType ? undefined : "Connect this rig to fix its stats"}
                              onClick={() => handleRepairStats(d.id)}
                            >
                              {repairing === d.id ? "Fixing\u2026" : "Fix stats"}
                            </button>
                            <button
                              className="social-mini-btn social-mini-quiet"
                              disabled={busy}
                              onClick={() => setConfirming(d.id)}
                            >
                              Remove
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <p className="social-gate-note">
            This only touches what the account has stored. The rig itself keeps
            its own counters either way.
          </p>
        </section>
        </>
      )}

      {section === "friends" && (
        <>
        {/* --------------------------------------------------------- friends */}
        <section className="social-section">
          <h3 className="social-section-title">Friends</h3>

          <div className="social-row">
            <span className="social-row-label">Your code</span>
            <span className="social-row-end">
              <span className="social-row-value">{identity.friendCode}</span>
              <button
                className="social-mini-btn"
                onClick={() => copy(identity.friendCode, "friend")}
              >
                {copied === "friend" ? "Copied" : "Copy"}
              </button>
            </span>
          </div>
          <p className="social-gate-note">
            Hand this to someone so they can add you. Nobody can find it from the
            leaderboard.
          </p>

          <div className="social-inline-form">
            <input
              className="social-text-input social-text-mono"
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value.toUpperCase().slice(0, 8))}
              placeholder="Add by code"
              maxLength={8}
              disabled={busy}
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
            />
            <button
              className="social-inline-btn"
              onClick={handleAddFriend}
              disabled={busy || (!isSpooky && codeInput.trim().length !== 8)}
            >
              Add
            </button>
          </div>

          {loading && <SocialLoading label="Loading your friends\u2026" />}

          {!loading && friends.incoming.length > 0 && (
            <>
              <h4 className="social-sublabel">Requests ({friends.incoming.length})</h4>
              <ul className="social-list">
                {friends.incoming.map((f) => (
                  <li key={f.id} className="social-friend">
                    <span className="social-friend-name">{f.name}</span>
                    <span className="social-friend-actions">
                      <button
                        className="social-mini-btn"
                        onClick={() => handleAccept(f.id)}
                        disabled={busy}
                      >
                        Accept
                      </button>
                      <button
                        className="social-mini-btn social-mini-quiet"
                        onClick={() => handleRemove(f.id)}
                        disabled={busy}
                      >
                        Decline
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}

          {!loading && (
            <div className="social-sublabel-row">
              <h4 className="social-sublabel">
                {friends.friends.length > 0 ? `Friends (${friends.friends.length})` : "Friends"}
              </h4>
              {/* Friends and friend requests only. Reopening the Social tab
                  remounts this pane and reloads everything. */}
              <button
                className="social-mini-btn"
                onClick={handleRefresh}
                disabled={refreshing || cooldown.cooling}
              >
                {refreshing
                  ? "…"
                  : cooldown.cooling
                    ? `${cooldown.remaining}s`
                    : "Refresh"}
              </button>
            </div>
          )}
          {loading ? null : friends.friends.length === 0 ? (
            <p className="social-gate-note">Nobody yet. Swap codes with someone.</p>
          ) : (
            <ul className="social-list">
              {friends.friends.map((f) => (
                <li key={f.id} className="social-friend">
                  <span className="social-friend-name">{f.name}</span>
                  <span className="social-friend-actions">
                    <button
                      className="social-mini-btn"
                      onClick={() => setViewing({ id: f.id, name: f.name })}
                      disabled={busy}
                    >
                      Profiles
                    </button>
                    <button
                      className="social-mini-btn social-mini-quiet"
                      onClick={() => handleRemove(f.id)}
                      disabled={busy}
                    >
                      Remove
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}

          {!loading && friends.outgoing.length > 0 && (
            <>
              <h4 className="social-sublabel">Sent ({friends.outgoing.length})</h4>
              <ul className="social-list">
                {friends.outgoing.map((f) => (
                  <li key={f.id} className="social-friend">
                    <span className="social-friend-name">{f.name}</span>
                    <span className="social-friend-actions">
                      <span className="social-friend-meta">Waiting</span>
                      <button
                        className="social-mini-btn social-mini-quiet"
                        onClick={() => handleRemove(f.id)}
                        disabled={busy}
                      >
                        Cancel
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
        </>
      )}

      {section === "advanced" && <SocialRemote />}
    </div>
  );
}
