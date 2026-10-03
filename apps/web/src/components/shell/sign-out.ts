/** Where sign-out ends: a full page load, so no app UI can stay on screen after the session ends. */
export const SIGNED_OUT_URL = "/login?signedout=1";
/** Where a sign-out that failed (offline, server error, no answer) ends: the sign-out page, saying so, with the button. */
export const SIGN_OUT_FAILED_URL = "/logout?error=1";
/** A sign-out request that has not answered by then counts as failed. */
export const SIGN_OUT_TIMEOUT_MS = 10_000;

let leaving = false;

/**
 * Cover the whole app with a plain element on <body>, outside React: closing the menu (Escape, a click outside) unmounts
 * the item that started sign-out, and the cover must stay until the page is left.
 */
function coverApp(): void {
  const cover = document.createElement("div");
  cover.setAttribute("role", "status");
  cover.setAttribute("aria-live", "polite");
  cover.dataset.testid = "signing-out";
  cover.className = "fixed inset-0 z-[100] grid place-items-center bg-bg text-[0.9375rem] text-ink-2";
  cover.textContent = "Signing out…";
  document.body.append(cover);
}

/**
 * Cover the app, run the logout server action, then leave with a full page load (`location.replace`, so Back does not
 * return to the signed-in page). Never throws: a failed or unanswered action still leaves, to the sign-out page with an
 * error. A second call while one is running does nothing.
 */
export async function signOutAndLeave(action: () => Promise<void>, go: (url: string) => void = (url) => window.location.replace(url)): Promise<void> {
  if (leaving) return;
  leaving = true;
  coverApp();
  let url = SIGNED_OUT_URL;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      action(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("sign-out timed out")), SIGN_OUT_TIMEOUT_MS);
      }),
    ]);
  } catch {
    url = SIGN_OUT_FAILED_URL;
  } finally {
    clearTimeout(timer);
  }
  go(url);
  leaving = false;
}
