export type TrustProxySetting = false | number;

export const MAX_TRUST_PROXY_HOPS = 5;

const NON_NEGATIVE_INT_REGEX = /^(0|[1-9]\d*)$/;

/**
 * Validates the TRUST_PROXY environment setting at startup.
 *
 * - undefined or empty string -> false (safe default: do not trust proxy headers)
 * - "false" or "0" -> false
 * - integer hop count "1".."5" -> numeric hop count passed to Express app.set("trust proxy", n)
 *
 * Rejects "true", negative numbers, decimals, excessive hop counts, and arbitrary strings
 * without echoing raw input values.
 */
export function parseTrustProxy(raw: string | undefined): TrustProxySetting {
  if (raw === undefined) {
    return false;
  }

  const trimmed = raw.trim();
  if (trimmed === "" || trimmed.toLowerCase() === "false") {
    return false;
  }

  if (!NON_NEGATIVE_INT_REGEX.test(trimmed)) {
    throw new Error(
      `TRUST_PROXY configuration error: expected "false" or an integer hop count between 0 and ${MAX_TRUST_PROXY_HOPS}`,
    );
  }

  const hops = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(hops) || hops < 0 || hops > MAX_TRUST_PROXY_HOPS) {
    throw new Error(
      `TRUST_PROXY configuration error: hop count must be between 0 and ${MAX_TRUST_PROXY_HOPS}`,
    );
  }

  return hops === 0 ? false : hops;
}
