export type WsParamValue = string | number | boolean | null | undefined | WsParamValue[] | { [k: string]: WsParamValue };

/**
 * Flatten nested params the way Moodle's REST server expects them:
 * `{ courseids: [1, 2] }` → `courseids[0]=1&courseids[1]=2`,
 * `{ plugindata: { a: { text: "x" } } }` → `plugindata[a][text]=x`. Booleans become 1/0; null/undefined are dropped.
 */
export function encodeWsParams(params: Record<string, WsParamValue>): URLSearchParams {
  const out = new URLSearchParams();
  const walk = (prefix: string, value: WsParamValue): void => {
    if (value === null || value === undefined) return;
    if (Array.isArray(value)) {
      value.forEach((v, i) => walk(`${prefix}[${i}]`, v));
    } else if (typeof value === "object") {
      for (const [k, v] of Object.entries(value)) walk(`${prefix}[${k}]`, v);
    } else if (typeof value === "boolean") {
      out.append(prefix, value ? "1" : "0");
    } else {
      out.append(prefix, String(value));
    }
  };
  for (const [k, v] of Object.entries(params)) walk(k, v);
  return out;
}
