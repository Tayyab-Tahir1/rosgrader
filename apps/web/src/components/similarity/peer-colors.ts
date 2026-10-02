/**
 * One colour per compared peer (legend, gutter bars and line tints), from the existing status tokens so both themes
 * keep their contrast: amber, violet, cyan. Class names are spelled out so Tailwind sees them.
 */
export interface PeerColor {
  /** Text on the tinted background (AA in both themes, same pairs as the status chips). */
  text: string;
  tint: string;
  bar: string;
  /** Inset marker for a line, as an arbitrary shadow. */
  stripe: string;
}

export const PEER_COLORS: PeerColor[] = [
  { text: "text-warn", tint: "bg-warn-bg", bar: "bg-warn", stripe: "shadow-[inset_3px_0_0_var(--status-warn)]" },
  { text: "text-needs-human", tint: "bg-needs-human-bg", bar: "bg-needs-human", stripe: "shadow-[inset_3px_0_0_var(--status-needs-human)]" },
  { text: "text-extension", tint: "bg-extension-bg", bar: "bg-extension", stripe: "shadow-[inset_3px_0_0_var(--status-extension)]" },
];

export const peerColor = (index: number): PeerColor => PEER_COLORS[index % PEER_COLORS.length];

export const percent = (score: number) => `${Math.round(score * 100)} %`;
