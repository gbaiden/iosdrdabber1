import { useState } from "react";
import { DEAL_CODE, DEAL_GROUPS, dealHref } from "../deals";

interface Props {
  onClose: () => void;
  /** App's Buy Me a Dab handler, so the widget lives in one place. */
  onDonate: () => void;
}

/**
 * Deals, inside the app. Used to be a link out to skrunk.org/Codes; now it is
 * an overlay like Social, so nobody leaves the site to find a code. Only the
 * store links themselves open a new tab.
 *
 * The content lives in deals.ts.
 */
export default function DealsView({ onClose, onDonate }: Props) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(DEAL_CODE);
      setCopied(true);
      setCopyFailed(false);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Refused outside a secure context and in some in-app browsers. The code
      // is on screen and selectable, so say so instead of failing silently.
      setCopyFailed(true);
    }
  };

  return (
    <div className="social-view deals-view">
      <header className="social-header">
        <span className="social-title">Deals</span>
        <button className="social-close" onClick={onClose} aria-label="Back to controller">
          &#10005;
        </button>
      </header>

      <div className="social-scroll">
        <div className="social-pane">
          <div className="deals-hero">
            <img className="deals-avatar" src="./pfp.webp" alt="" width={56} height={56} />
            <div>
              <div className="deals-handle">@skrunkle</div>
              <div className="deals-sub">Links and discounts</div>
            </div>
          </div>

          <div className="deals-code">
            <div className="deals-code-text">
              <span className="deals-code-label">Use code</span>
              <span className="deals-code-value">{DEAL_CODE}</span>
            </div>
            <button className="deals-copy" onClick={copyCode}>
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          {copyFailed && (
            <p className="deals-hint">Couldn&#39;t copy. Select the code and copy it by hand.</p>
          )}

          {DEAL_GROUPS.map((group) => (
            <section className="deals-group" key={group.discount}>
              <h3 className="social-section-title">{group.discount}</h3>
              <ul className="deals-list">
                {group.deals.map((deal) => (
                  <li key={deal.name}>
                    <a className="deals-link" href={dealHref(deal)} target="_blank" rel="noopener">
                      <span className="deals-name">{deal.name}</span>
                      <svg className="deals-arrow" width="14" height="14" viewBox="0 0 24 24" fill="none"
                        stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M7 17L17 7M8 7h9v9" />
                      </svg>
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          ))}

          <section className="deals-group">
            <h3 className="social-section-title">Support me directly</h3>
            <button className="deals-donate" onClick={onDonate}>Buy me a dab</button>
          </section>
        </div>
      </div>
    </div>
  );
}
