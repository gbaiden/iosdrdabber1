import spiderUrl from "../assets/hw-spider.svg";

/**
 * A pixel spider hanging from the top right corner on a thread. Every so often
 * it lowers itself further, hangs there a moment and climbs back up (CSS).
 * Decorative only.
 */
export default function HalloweenSpider() {
  return (
    <div className="hspider" aria-hidden="true">
      <span className="hspider-thread" />
      <img className="hspider-body" src={spiderUrl} alt="" width={22} height={14} draggable={false} />
    </div>
  );
}
