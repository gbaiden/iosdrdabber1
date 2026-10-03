/**
 * Everything on the Deals screen. Edit this file to add, remove or change a
 * store; the screen lays itself out from it.
 *
 * Mirrors skrunk.org/Codes, which stays live as the public page (and keeps its
 * SEO). The app just no longer sends people there.
 */

export const DEAL_CODE = "SKRUNKDABS";

export interface Deal {
  name: string;
  url: string;
  /**
   * Used instead of `url` outside Chromium browsers. The Dr.Dabber affiliate
   * link misbehaves in Safari and Firefox, so the old page swapped in the
   * plain store link there, and this keeps doing that.
   */
  urlNonChromium?: string;
}

export interface DealGroup {
  /** Shown as the group heading, e.g. "20% off". */
  discount: string;
  deals: Deal[];
}

export const DEAL_GROUPS: DealGroup[] = [
  {
    discount: "20% off",
    deals: [
      { name: "Omquartz", url: "https://omquartz.com/?ref=Skrunk" },
      { name: "Voozr", url: "https://www.voozr.com/?rs_ref=YIQE03Gk" },
    ],
  },
  {
    discount: "10% off",
    deals: [
      {
        name: "Dr.Dabber",
        url: "https://drdabber.sjv.io/c/6908120/1892868/22644",
        urlNonChromium: "https://www.drdabber.com/",
      },
      { name: "The Dab Hut", url: "https://thedabhut.com/?wpam_id=17" },
      { name: "Jcvap", url: "https://jcvap.com/?ref=skrunk" },
      { name: "AerifyDigital", url: "https://aerify.digital/partners/skrunk/" },
    ],
  },
];

/** Same check the old page used: `window.chrome` exists in Chromium browsers. */
export function dealHref(deal: Deal): string {
  const chromium = typeof window !== "undefined" && "chrome" in window;
  return !chromium && deal.urlNonChromium ? deal.urlNonChromium : deal.url;
}
