/** Base class for every failure of the Moodle web-service client. */
export class MoodleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** Moodle answered with an `{exception, errorcode, message}` payload. */
export class MoodleApiError extends MoodleError {
  constructor(
    readonly errorcode: string,
    message: string,
    readonly exception?: string,
  ) {
    super(message);
  }
}

/** Token missing, expired or revoked — the caller must send the user through login again. */
export class MoodleAuthError extends MoodleApiError {
  readonly relogin = true as const;
}

/** The token is valid but the user's role may not call this function. */
export class MoodleAccessError extends MoodleApiError {}

/** Network failure, non-2xx status or a payload that is not the shape we expect. */
export class MoodleTransportError extends MoodleError {}

export class MoodleFileTooLargeError extends MoodleError {
  constructor(readonly limitBytes: number) {
    super(`Moodle file exceeds the ${limitBytes}-byte limit`);
  }
}

const AUTH_CODES = new Set([
  "invalidtoken",
  "invalidlogin",
  "tokenexpired",
  "expiredtoken",
  "forcepasswordchangenotice",
  "usernotfullysetup",
]);
const ACCESS_CODES = new Set([
  "accessexception",
  "nopermissions",
  "servicenotavailable",
  "webservicenotavailable",
  "enablewsdescription",
  "requireloginerror",
  "cannotviewprofile",
  "nopermissiontoviewgrades",
]);

export function mapMoodlePayload(payload: {
  exception?: string;
  errorcode?: string;
  error?: string;
  message?: string;
}): MoodleApiError {
  const code = payload.errorcode ?? "unknown";
  const message = payload.message ?? payload.error ?? code;
  if (AUTH_CODES.has(code)) return new MoodleAuthError(code, message, payload.exception);
  if (ACCESS_CODES.has(code) || payload.exception === "webservice_access_exception") {
    return new MoodleAccessError(code, message, payload.exception);
  }
  return new MoodleApiError(code, message, payload.exception);
}

/** True when the payload is a Moodle error envelope rather than data. */
export function isMoodleErrorPayload(value: unknown): value is {
  exception?: string;
  errorcode?: string;
  error?: string;
  message?: string;
} {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return typeof v.exception === "string" || (typeof v.errorcode === "string" && "message" in v) || typeof v.error === "string";
}
