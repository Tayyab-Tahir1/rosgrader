/** Shared by the fake AI server and the AI spec (importing the server module itself would start it). */
export const FAKE_AI_PORT = 3295;
export const FAKE_AI_KEY = "fake-key-1234567890-abcdef";
/** S42: the access token the fake GitHub's private repository accepts (synthetic). */
export const FAKE_GITHUB_TOKEN = `github_pat_${"E2eFake0".repeat(10)}`;
/** Shaped like a Gemini key (the "AIza" prefix picks the Gemini preset), accepted by the fake only — not a real key. */
export const FAKE_GEMINI_KEY = "AIzaFAKE-e2e-not-a-real-key-0000000000";
