/** Where sign-out ends: a full page load, so no app UI can stay on screen after the session ends. */
export const SIGNED_OUT_URL = "/login?signedout=1";
/** Where a sign-out that failed (offline, server error) ends: the sign-out page, saying so, with the button again. */
export const SIGN_OUT_FAILED_URL = "/logout?error=1";

/**
 * Run the logout server action, then leave the app with a full page load (`location.replace`, so Back does not return
 * to the signed-in page). Never throws: a failed action still leaves, to the sign-out page with an error.
 */
export async function signOutAndLeave(action: () => Promise<void>, go: (url: string) => void = (url) => window.location.replace(url)): Promise<void> {
  let url = SIGNED_OUT_URL;
  try {
    await action();
  } catch {
    url = SIGN_OUT_FAILED_URL;
  }
  go(url);
}
