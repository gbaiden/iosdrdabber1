/**
 * Indeterminate loading bar.
 *
 * Indeterminate on purpose: every one of these waits on a Supabase round trip
 * with no progress to report, and a percentage that isn't measuring anything
 * is a lie that gets noticed the first time it sticks at 90%.
 *
 * The free tier also pauses a project after a week idle, so the first call
 * after a quiet spell can take several seconds. A bar that is visibly moving
 * is the difference between "slow" and "broken".
 */

interface Props {
  /** What is being waited on. Shown under the bar. */
  label?: string;
}

export default function SocialLoading({ label = "Loading…" }: Props) {
  return (
    // aria-live so a screen reader announces the wait; the bar itself is
    // decoration and says nothing the label doesn't.
    <div className="social-loading" role="status" aria-live="polite">
      <div className="social-loading-bar" aria-hidden="true">
        <div className="social-loading-fill" />
      </div>
      <span className="social-loading-label">{label}</span>
    </div>
  );
}
