/**
 * Header icons. One stroke style (Lucide-like, 1.8px, round caps) so the bar
 * reads as one set, instead of the mixed emoji it used before.
 */
const base = {
  width: 18, height: 18, viewBox: "0 0 24 24", fill: "none",
  stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const, "aria-hidden": true,
};

export const IconSettings = () => (
  <svg {...base}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33 1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82 1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>
);
export const IconLight = () => (
  <svg {...base}><path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.2 1 2V17h6v-.3c0-.8.4-1.5 1-2A7 7 0 0 0 12 2z" /></svg>
);
export const IconStats = () => (
  <svg {...base}><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></svg>
);
export const IconShare = () => (
  <svg {...base}><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M16 6l-4-4-4 4M12 2v13" /></svg>
);
export const IconDonate = () => (
  <svg {...base}><path d="M17 8h1a4 4 0 0 1 0 8h-1M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V8zM6 2v3M10 2v3M14 2v3" /></svg>
);
export const IconBluetooth = () => (
  <svg {...base} width={26} height={26}><path d="M7 7l10 10-5 5V2l5 5L7 17" /></svg>
);
export const IconPower = () => (
  <svg {...base} width={16} height={16}><path d="M12 2v10M18.4 6.6a9 9 0 1 1-12.8 0" /></svg>
);
export const IconClose = () => (
  <svg {...base}><path d="M18 6 6 18M6 6l12 12" /></svg>
);
export const IconCheck = () => (
  <svg {...base} width={16} height={16}><path d="M20 6 9 17l-5-5" /></svg>
);
export const IconInfo = () => (
  <svg {...base} width={16} height={16}><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
);
export const IconLock = () => (
  <svg {...base} width={16} height={16}><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
);
export const IconUnlock = () => (
  <svg {...base} width={16} height={16}><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 7.5-2" /></svg>
);
export const IconBroom = () => (
  <svg {...base} width={16} height={16}><path d="M19 3 11 11M8.5 10.5l5 5M13.5 15.5 9 21H3v-2l3-1-1-3 3.5-4.5" /></svg>
);
export const IconBatteryLow = () => (
  <svg {...base} width={20} height={20}><rect x="2" y="7" width="17" height="10" rx="2" /><path d="M22 11v2M6 10.5v3" /></svg>
);
/** Points right; rotate it to point down (the curve panel turns it when open). */
export const IconChevron = () => (
  <svg {...base} width={18} height={18} strokeWidth={2.2}><path d="M9 6l6 6-6 6" /></svg>
);
