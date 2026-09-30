/** Uni-ID sign-in configuration (server-side env). */

export type LoginMode = "relay" | "dev";

/** `relay` = real Uni-ID sign-in through services/relay; anything else keeps the S1 behaviour (dev stub only). */
export function loginMode(): LoginMode {
  return process.env.ROSGRADER_LOGIN_MODE === "relay" ? "relay" : "dev";
}

export function moodleUrl(): string {
  return (process.env.ROSGRADER_MOODLE_URL || "https://moodle.taltech.ee").trim().replace(/\/+$/, "");
}

export function relayUrl(): string {
  return (process.env.ROSGRADER_RELAY_URL || "http://127.0.0.1:7790").trim().replace(/\/+$/, "");
}

export function relaySecret(): string {
  const secret = process.env.RELAY_SHARED_SECRET ?? "";
  if (secret.length < 32) throw new Error("RELAY_SHARED_SECRET must be set (at least 32 characters)");
  return secret;
}

/** Ops override: forces the manual token sign-in on even when no admin can sign in to enable it. */
export function manualLoginForced(): boolean {
  return process.env.ROSGRADER_MANUAL_LOGIN === "1";
}
