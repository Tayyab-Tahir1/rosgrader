import { type Appearance, BASE_FONT_PX, BASE_LINE_PX, codeMetrics, MAX_ZOOM, MIN_ZOOM, normalizeCodeZoom, normalizeTextSize } from "@/lib/db/appearance-values";

/** Where the choice is mirrored for the pre-paint script: localStorage first, then this cookie (`<s|m|l>.<zoom>`). */
export const TEXT_KEY = "rg-text";
export const ZOOM_KEY = "rg-code-zoom";
export const APPEARANCE_COOKIE = "rg-appearance";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

// Shared by both scripts: `t`/`z` already validated; sets html[data-text], data-code-zoom and the code metrics.
const APPLY = `function a(t,z){var d=document.documentElement;d.setAttribute("data-text",t);d.setAttribute("data-code-zoom",String(z));d.style.setProperty("--code-font",Math.round(${BASE_FONT_PX}*z)/100+"px");d.style.setProperty("--code-line",Math.round(${BASE_LINE_PX}*z/100)+"px")}`;
const VALID = `function v(t,z){z=/^\\d{2,3}$/.test(z||"")?Number(z):100;return[t==="s"||t==="m"||t==="l"?t:"m",z>=${MIN_ZOOM}&&z<=${MAX_ZOOM}?z:100]}`;

/**
 * Runs before first paint on every page: the choice mirrored in localStorage (else the cookie) sets the root text size
 * and the code zoom, so nothing renders at the wrong size first. Invalid values fall back to Medium / 100 %.
 */
export const TEXT_SCRIPT = `(function(){${APPLY}${VALID}try{var t=null,z=null;try{t=localStorage.getItem("${TEXT_KEY}");z=localStorage.getItem("${ZOOM_KEY}")}catch(e){}if(!t||!z){var c=/(?:^|;\\s*)${APPEARANCE_COOKIE}=([a-z])\\.(\\d{2,3})(?:;|$)/.exec(document.cookie);if(c){t=t||c[1];z=z||c[2]}}var r=v(t,z);a(r[0],r[1])}catch(e){}})();`;

/**
 * For the signed-in shell: the user's saved values (the source of truth, so they follow the account to a new device)
 * are applied and mirrored into localStorage and the cookie. The values are re-validated here and serialised with
 * JSON.stringify, so nothing but a preset letter and a whole number can reach the script.
 */
export function appearanceScript(appearance: Appearance): string {
  const t = normalizeTextSize(appearance.textSize);
  const z = normalizeCodeZoom(appearance.codeZoom);
  const data = JSON.stringify({ t, z }).replace(/</g, "\\u003c");
  return `(function(p){${APPLY}try{a(p.t,p.z);try{localStorage.setItem("${TEXT_KEY}",p.t);localStorage.setItem("${ZOOM_KEY}",String(p.z))}catch(e){}document.cookie="${APPEARANCE_COOKIE}="+p.t+"."+p.z+"; path=/; max-age=${COOKIE_MAX_AGE}; samesite=lax"+(location.protocol==="https:"?"; secure":"")}catch(e){}})(${data});`;
}

/** Client side: apply a change at once and mirror it (the server save follows separately). */
export function applyAppearance(appearance: Appearance): void {
  const t = normalizeTextSize(appearance.textSize);
  const z = normalizeCodeZoom(appearance.codeZoom);
  const html = document.documentElement;
  const { fontPx, linePx } = codeMetrics(z);
  html.setAttribute("data-text", t);
  html.setAttribute("data-code-zoom", String(z));
  html.style.setProperty("--code-font", `${fontPx}px`);
  html.style.setProperty("--code-line", `${linePx}px`);
  try {
    localStorage.setItem(TEXT_KEY, t);
    localStorage.setItem(ZOOM_KEY, String(z));
  } catch {
    /* storage unavailable: the cookie below still carries the choice */
  }
  document.cookie = `${APPEARANCE_COOKIE}=${t}.${z}; path=/; max-age=${COOKIE_MAX_AGE}; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;
}

/** What <html> shows right now (the pre-paint script set it). */
export function currentAppearance(): Appearance {
  const html = document.documentElement;
  return { textSize: normalizeTextSize(html.dataset.text), codeZoom: normalizeCodeZoom(html.dataset.codeZoom) };
}
