import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { PROFILE_NAME_MAX, normalizeProfileName } from "../profileNames";

export type ProfileNameStatus = "loading" | "ready" | "offline";

interface Props {
  /** The active profile, 1-5. The field always names this one. */
  profile: number;
  /** What the account holds for it, or null when it has no name. */
  name: string | null;
  /** loading and offline both leave the field read-only. */
  status: ProfileNameStatus;
  /** Resolves once stored. Rejects when the save failed. */
  onSave: (profile: number, name: string) => Promise<void>;
}

type SaveState = "idle" | "saving" | "saved" | "failed";

interface Edit {
  /** Fixed when typing starts. See the effect below for why. */
  profile: number;
  /** The name when the edit began, so an unchanged field saves nothing. */
  before: string;
  text: string;
}

const STATE_LABEL: Record<SaveState, string> = {
  idle: "",
  saving: "Saving",
  saved: "Saved",
  failed: "Not saved. Check your connection and try again.",
};

const STATE_GLYPH: Record<SaveState, string> = {
  idle: "",
  saving: "…",
  saved: "✓",
  failed: "!",
};

/**
 * "Profile name:" under Current Device, shown only with Social on and a rig
 * connected.
 *
 * Saves on Enter or when focus leaves, like the target and hold time fields;
 * Escape backs out. While nobody is typing the input just shows the stored
 * name, so a name arriving from the account, or the rig switching profile,
 * needs no syncing into local state.
 */
export default function ProfileNameField({ profile, name, status, onSave }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const resetTimer = useRef<number | null>(null);
  // Set by Escape so the blur that follows doesn't save.
  const discarding = useRef(false);

  // The rig's own button can change profile in the middle of an edit. The
  // edit belongs to the profile it started on, so commit it there now rather
  // than letting it land on whichever profile is active when focus finally
  // leaves.
  useEffect(() => {
    if (edit && edit.profile !== profile) inputRef.current?.blur();
  }, [edit, profile]);

  useEffect(() => () => {
    if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
  }, []);

  const flash = (next: SaveState, ms: number) => {
    if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
    setSaveState(next);
    resetTimer.current = window.setTimeout(() => {
      resetTimer.current = null;
      setSaveState("idle");
    }, ms);
  };

  const commit = () => {
    const current = edit;
    setEdit(null);
    if (discarding.current) {
      discarding.current = false;
      return;
    }
    if (!current) return;

    const next = normalizeProfileName(current.text);
    if (next === current.before) return;

    if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
    setSaveState("saving");
    onSave(current.profile, next).then(
      () => flash("saved", 1500),
      () => flash("failed", 4000),
    );
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.currentTarget.blur();
    } else if (e.key === "Escape") {
      discarding.current = true;
      e.currentTarget.blur();
    }
  };

  const valid = profile >= 1 && profile <= 5;
  const editable = status === "ready" && valid;
  const stored = name ?? "";

  return (
    <div className="profile-name-row">
      <label className="profile-name-label" htmlFor="profile-name-input">
        Profile name:
      </label>
      {/* The status mark is positioned rather than laid out, so the row
          centres the label and the box alone. In the flow it pulled the pair
          off centre by its own width. */}
      <span className="profile-name-input-wrap">
        <input
          ref={inputRef}
          id="profile-name-input"
          className="profile-name-input"
          type="text"
          value={edit ? edit.text : stored}
          placeholder={
            status === "loading" ? "Loading…"
              : status === "offline" ? "Offline"
              : valid ? `Profile ${profile}`
              : ""
          }
          title={status === "offline" ? "Can't reach your Social account right now" : undefined}
          maxLength={PROFILE_NAME_MAX}
          disabled={!editable}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="done"
          onFocus={() => setEdit({ profile, before: stored, text: stored })}
          onChange={(e) => {
            const text = e.target.value;
            setEdit((cur) => (cur ? { ...cur, text } : { profile, before: stored, text }));
          }}
          onBlur={commit}
          onKeyDown={onKeyDown}
        />
        <span
          className={`profile-name-state ${saveState}`}
          role="status"
          aria-label={STATE_LABEL[saveState]}
          title={STATE_LABEL[saveState] || undefined}
        >
          {STATE_GLYPH[saveState]}
        </span>
      </span>
    </div>
  );
}
