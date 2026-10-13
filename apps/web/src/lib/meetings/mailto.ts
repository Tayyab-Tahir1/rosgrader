/** Desktop Outlook stops reading a mailto: link at about 2 000 characters; past this the page offers a copy instead. */
export const MAILTO_MAX_LENGTH = 1900;

export interface MailtoInput {
  to?: readonly string[];
  bcc?: readonly string[];
  subject: string;
  body?: string;
}

export interface Mailto {
  href: string;
  /** False when the link is too long for the mail app; copy `addresses` instead. */
  fits: boolean;
  addresses: string[];
}

const EMAIL = /^[^\s@,;<>"()]+@[^\s@,;<>"()]+\.[^\s@,;<>"()]+$/;

/** Plausible, de-duplicated addresses (lower case); anything else is dropped. */
export function cleanAddresses(list: readonly (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const a of list) {
    const v = a?.trim().toLowerCase();
    if (v && EMAIL.test(v)) out.add(v);
  }
  return [...out];
}

/**
 * A mailto: link that opens the computer's mail app (Outlook) with the recipients and subject filled in. Every
 * part is percent-encoded, so a name or subject can't add headers. The sender is the mail app's own account.
 */
export function mailtoFor(input: MailtoInput): Mailto {
  const to = cleanAddresses(input.to ?? []);
  const bcc = cleanAddresses(input.bcc ?? []).filter((a) => !to.includes(a));
  const query = [
    bcc.length > 0 ? `bcc=${bcc.map(encodeURIComponent).join(",")}` : null,
    `subject=${encodeURIComponent(input.subject)}`,
    input.body ? `body=${encodeURIComponent(input.body)}` : null,
  ].filter(Boolean);
  const href = `mailto:${to.map(encodeURIComponent).join(",")}?${query.join("&")}`;
  return { href, fits: href.length <= MAILTO_MAX_LENGTH, addresses: [...to, ...bcc] };
}

/** "TA meeting — IAS0220" from the Moodle course name ("IAS0220_EN_2026_sügis"). */
export function meetingSubject(courseName: string): string {
  const code = courseName.split(/[_\s]/)[0] || courseName;
  return `TA meeting — ${code}`;
}
