/**
 * Every Microsoft / Moodle page the relay recognises, in one table so it can be patched after a live test
 * without touching the state machine. Rules are evaluated top to bottom inside the page; the first rule with a
 * visible selector (or a matching visible text) wins. Keep error pages above the pages they overlay.
 *
 * Confidence notes (checked in the supervisor's live test, see docs/runbooks/uniid-live-test.md):
 *   ✔ = ids documented in the brief / long-stable Microsoft ids
 *   ? = best knowledge, not yet seen on the TalTech tenant — first place to look when a login gets stuck.
 */

export const PAGE_KINDS = [
  "bad_username",
  "bad_password",
  "mfa_denied",
  "mfa_timeout",
  "proof_up",
  "blocked",
  "kmsi",
  "number_match",
  "call",
  "push",
  "totp",
  "proof_choice",
  "account_picker",
  "password",
  "email",
  "passkey",
  "ms_error",
] as const;
export type MsPageKind = (typeof PAGE_KINDS)[number];

export interface PageRule {
  kind: MsPageKind;
  /** CSS selectors; any visible match selects the rule. */
  visible?: readonly string[];
  /** Case-insensitive regex sources matched against the page's rendered text (document.body.innerText). */
  text?: readonly string[];
  /** Case-insensitive regex sources matched against each visible heading's own text (HEADING_SELECTORS). */
  heading?: readonly string[];
  /**
   * The page may show a number-match number with no known id: look for it by its shape (see MS.numberShape) and
   * read the page as number_match when one is there, as this rule's kind otherwise.
   */
  numberByShape?: boolean;
}

/** Controls the driver clicks or types into. The first visible selector of each list is used. */
export const MS = {
  emailInput: ["#i0116", 'input[name="loginfmt"]', 'input[type="email"]'], // ✔
  passwordInput: ["#i0118", 'input[name="passwd"]', 'input[type="password"]'], // ✔
  /** The "who is signing in" banner of the password view; absent on a first page that still asks for the email. */
  identityBanner: ["#displayName"], // ✔
  /** "Next" on the email view, "Sign in" on the password view, "Yes" on "Stay signed in?". */
  submit: ["#idSIButton9", 'input[type="submit"][data-report-event="Signin_Submit"]', '[data-testid="primaryButton"]'], // ✔
  kmsiNo: ["#idBtn_Back", "#declineButton", '[data-testid="secondaryButton"]'], // ✔ / ? (new UI)
  kmsiDontShow: ["#KmsiCheckboxField"], // ✔
  totpInput: ["#idTxtBx_SAOTCC_OTC", 'input[name="otc"]'], // ✔
  totpSubmit: ["#idSubmit_SAOTCC_Continue"], // ✔
  totpError: ["#idSpan_SAOTCC_Error_OTC"], // ?
  /** The number to type in Authenticator: the classic id, the new UI's id, the shared class. */
  numberDisplay: ["#idRichContext_DisplaySign", "#idRemoteNGC_DisplaySign", ".displaySign"], // ✔ (#idRemoteNGC_DisplaySign: live 2026-10-03)
  /**
   * New-UI "Approve sign in" page (live 2026-10-02: seen, without a known id for the number). Only when no
   * `numberDisplay` element is shown, the number is looked for by its shape (detect.ts, FIND_NUMBER_SOURCE):
   * - only inside the matched heading's nearest `container` (the page's main / form card, else the heading's parent), so
   *   the footer and other page chrome are never searched;
   * - a visible element with no child elements whose own text is only 1–3 digits, at least 4×4 px, not clipped, standing
   *   alone (its parent holds no text of its own: a "phone ending in 34" inside a sentence is not a number);
   * - nothing inside `exclude` (links, buttons, labels, timers, live regions, alerts, hidden-from-AT parts);
   * - exactly one such element, else none: 0 or ≥ 2 candidates read as push (never a guess);
   * - and only when the card's text asks for a number (`cues`): without one the page is push.
   */
  numberShape: {
    digits: "^\\d{1,3}$",
    /** Case-insensitive regex sources: the card's own words asking the user to type a number. */
    cues: ["enter the number", "number shown", "type the number", "matching number"], // ? (live: wording of the new UI not yet seen)
    container: 'main, form, [role="main"]',
    exclude:
      'footer, #footer, .footer, [role="contentinfo"], a, button, label, legend, time, [role="timer"], [aria-live], [role="alert"], [aria-hidden="true"]',
  }, // ? (shape not yet confirmed)
  /** The new UI's Back button; the passkey page offers it when it has no other way (live 2026-10-02: seen). */
  back: ["#idBtn_Back"], // ? (live 2026-10-02: seen on the passkey page)
  /** "I can't use my Microsoft Authenticator app right now" / "Sign in another way". */
  otherWay: ["#signInAnotherWay"], // ?
  otherAccountTile: ["#otherTile", '[data-test-id="otherTile"]'], // ?
  /** "Verify your identity": the list of methods and its options (S16: the user picks one). */
  proofList: ["#idDiv_SAOTCS_Proofs"], // ?
  proofOption: ["[data-value]"], // ?
  /** Option `data-value` → method type. Anything else (FidoKey, WindowsHello, passkeys…) is never offered. */
  proofTypes: {
    push: ["PhoneAppNotification"], // ?
    app_code: ["PhoneAppOTP", "SoftwareTokenBasedTOTP"], // ? (third-party authenticator apps)
    sms: ["OneWaySMS"], // ?
    call: ["TwoWayVoiceMobile", "TwoWayVoiceOffice", "TwoWayVoiceAlternateMobile"], // ?
  },
  /** The code-entry page after "Text me": its text says the code was texted (case-insensitive regex sources). */
  smsHint: ["\\bwe texted\\b", "\\btext message\\b", "\\bsms\\b"], // ?
} as const;

export const PAGE_RULES: readonly PageRule[] = [
  { kind: "bad_username", visible: ["#usernameError"] }, // ✔
  { kind: "bad_password", visible: ["#passwordError"] }, // ✔
  // After "Deny" in Authenticator / "It's not me".
  {
    kind: "mfa_denied",
    visible: ["#idDiv_SAASDS_Title"],
    text: ["\\brequest (was )?denied\\b", "we didn't sign you in", "the call was (denied|declined|ended)"],
  }, // ? (call texts unchecked)
  // Authenticator was not answered in time.
  { kind: "mfa_timeout", visible: ["#idDiv_SAASTO_Title"], text: ["we didn't hear from you", "you didn't answer the call"] }, // ? (call text unchecked)
  // Security-info registration ("More information required") needs a real browser session.
  { kind: "proof_up", visible: ["#idSubmit_ProofUp_Redirect"], text: ["more information required"] }, // ✔ text / ? id
  // Conditional access, blocked accounts, locked accounts.
  {
    kind: "blocked",
    text: [
      "you cannot access this right now",
      "your sign-in was blocked",
      "your account (has been|is) locked",
      "your account has been temporarily locked",
      "help us protect your account",
    ],
  }, // ?
  { kind: "kmsi", visible: ["#KmsiCheckboxField", "#kmsiTitle", "#KmsiDescription"], text: ["stay signed in\\?"] }, // ✔
  { kind: "number_match", visible: ["#idRichContext_DisplaySign"] }, // ✔
  // "We're calling your phone": answer it and press #. Above "push", whose title it may share.
  { kind: "call", text: ["we['’]re calling your phone", "we are calling your phone", "answer the call"] }, // ?
  { kind: "push", visible: ["#idDiv_SAOTCAS_Title"], text: ["approve sign in request"] }, // ✔ text / ? id
  // New UI (login.microsoftonline.com, live 2026-10-02: seen with the user's account): heading exactly "Approve sign
  // in", with "Sign in another way". A visible 1–3 digit number makes it number_match.
  { kind: "push", heading: ["^approve sign in$"], numberByShape: true }, // ? (live 2026-10-02: seen)
  { kind: "totp", visible: ["#idTxtBx_SAOTCC_OTC"] }, // ✔
  {
    kind: "proof_choice",
    visible: ["#idDiv_SAOTCS_Proofs", '[data-value="PhoneAppNotification"]', '[data-value="PhoneAppOTP"]', '[data-value="OneWaySMS"]'],
  }, // ?
  { kind: "account_picker", visible: ["#tilesHolder", "#otherTile"], text: ["pick an account"] }, // ?
  // A visible password box makes the page "password" unless the email box is also there and still needs filling
  // (the combined first page): detect.ts reclassifies that case as "email".
  { kind: "password", visible: ["#i0118", 'input[name="passwd"]'] }, // ✔
  { kind: "email", visible: ["#i0116", 'input[name="loginfmt"]'] }, // ✔
  // Passkey / FIDO2 / Windows Hello: only the user's own device can answer it. Below the email and password pages (their
  // boxes are visible; a "sign-in options" link mentioning passkeys must not hide them) and below the proof list, whose
  // "Use a security key" option is handled there (S14).
  {
    kind: "passkey",
    text: ["face, fingerprint, pin,? or security key", "\\b(use|sign in with) (a |your )?passkey\\b", "\\b(insert|touch|use) your security key\\b"],
  }, // ? (texts from Microsoft's public sign-in pages; not yet seen on the TalTech tenant)
  // Any other Entra error page carries an AADSTS code.
  { kind: "ms_error", text: ["\\bAADSTS\\d{4,}"] }, // ✔
];

/** Moodle side of the flow. Paths are relative to wwwroot. */
export const MOODLE = {
  oidcStart: "/auth/oidc/?source=loginpage",
  loginPathPrefix: "/login/",
  oidcPathPrefix: "/auth/oidc/",
  /** Moodle's fatal-error box (e.g. auth_oidc "user not found"). Anywhere on the Moodle host → moodle_error. */
  fatalError: [".errormessage", "#notice.errorbox"],
  launchPath: "/admin/tool/mobile/launch.php",
  service: "moodle_mobile_app",
  urlScheme: "moodlemobile",
  /** iOS / "confirmed" variant of launch.php answers 200 with this link instead of a redirect. */
  launchLink: "#launchapp",
} as const;
