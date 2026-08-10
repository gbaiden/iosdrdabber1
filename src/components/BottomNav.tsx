import { useCallback } from "react";

export default function BottomNav() {
  const scrollToTop = useCallback(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  return (
    <nav className="bottom-nav" aria-label="Site navigation">
      <a className="bottom-nav-link" href="https://skrunk.org/skrunktools">Tools</a>
      <a className="bottom-nav-link" href="https://skrunk.org/tfrguide">TFR Guide</a>
      <a className="bottom-nav-link" href="https://skrunk.org/Codes/">Deals</a>
      <button className="bottom-nav-link active" onClick={scrollToTop}>Controller</button>
    </nav>
  );
}
