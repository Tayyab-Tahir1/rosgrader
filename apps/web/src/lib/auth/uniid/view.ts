/** JSON the /login/relay route handlers send to the browser. Client-safe (types only). */
export type RelayClientView =
  | { state: "idle" }
  | { state: "working"; expiresAt?: string }
  | { state: "mfa_number"; number: string; expiresAt?: string }
  | { state: "push_wait"; expiresAt?: string }
  | { state: "totp_required"; retry: boolean; expiresAt?: string }
  | { state: "done"; redirect: string }
  | { state: "failed"; code: string; message: string; retryAfterSec?: number; redirect?: string };
