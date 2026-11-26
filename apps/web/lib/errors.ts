/**
 * Explicit allowlist of approved, safe user-facing registration error messages.
 * Any message not in this allowlist is replaced with the generic fallback message.
 */
export const ALLOWED_REGISTRATION_ERROR_MESSAGES = new Set([
  "An account with this email already exists.",
  "Passwords do not match.",
  "Must be at least 8 characters long.",
  "An unexpected error occurred during registration. Please try again.",
]);

export const GENERIC_REGISTRATION_ERROR_MESSAGE =
  "An unexpected error occurred during registration. Please try again.";

export function sanitizeSignupErrorMessage(error: unknown): string {
  if (typeof error === "string" && ALLOWED_REGISTRATION_ERROR_MESSAGES.has(error)) {
    return error;
  }
  if (error instanceof Error && ALLOWED_REGISTRATION_ERROR_MESSAGES.has(error.message)) {
    return error.message;
  }
  return GENERIC_REGISTRATION_ERROR_MESSAGE;
}

/**
 * Backend services throw plain `Error`, so tRPC reports bad credentials and
 * duplicate emails alike as INTERNAL_SERVER_ERROR. Only the message text
 * distinguishes them, so matching on message is the only option available.
 *
 * Anything unrecognised falls back to a neutral message — we never assert a
 * cause we cannot actually verify.
 */

const GENERIC = "Something went wrong. Please try again.";

export interface MappedError {
  message: string;
  /** Set when the cause is confidently attributable to one field. */
  field?: "email" | "password" | "fullName";
}

function messageOf(error: unknown): string {
  if (!error) return "";
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && "message" in error) return String((error as { message: unknown }).message);
  return "";
}

export function mapSignUpError(error: unknown): MappedError {
  const sanitized = sanitizeSignupErrorMessage(error);
  if (sanitized === "An account with this email already exists.") {
    return { message: sanitized, field: "email" };
  }
  const raw = messageOf(error).toLowerCase();
  if (raw.includes("fetch") || raw.includes("network")) {
    return { message: "Cannot reach the server. Check your connection and try again." };
  }
  return { message: sanitized };
}

export function mapSignInError(error: unknown): MappedError {
  const raw = messageOf(error).toLowerCase();

  // Both "does not exists" and a hash mismatch mean the same thing to the user,
  // and collapsing them avoids confirming whether an email is registered.
  if (raw.includes("invalid email address or password") || raw.includes("does not exists")) {
    return { message: "That email and password combination isn't right." };
  }
  if (raw.includes("invalid authentication method")) {
    return { message: "This account can't sign in with a password." };
  }
  if (raw.includes("fetch") || raw.includes("network")) {
    return { message: "Cannot reach the server. Check your connection and try again." };
  }
  return { message: GENERIC };
}

/** Generic surface for mutations elsewhere in the app (forms, fields, profile). */
export function mapActionError(error: unknown, fallback = GENERIC): string {
  if (error instanceof Error && error.name === "AutosavePrerequisiteError" && error.message) {
    return error.message;
  }
  const raw = messageOf(error);
  if (!raw) return fallback;

  const lower = raw.toLowerCase();
  if (lower.includes("permission")) return "You don't have permission to do that.";
  if (lower.includes("not accepting responses")) return "This form is no longer accepting responses.";
  if (lower.includes("does not exist")) return "That item no longer exists.";
  if (lower.includes("fetch") || lower.includes("network")) {
    return "Cannot reach the server. Check your connection and try again.";
  }
  if (lower.includes("unauthorized")) return "Your session has expired. Please sign in again.";

  // Return sanitized validation messages directly to the user
  if (
    lower.includes("required") ||
    lower.includes("invalid") ||
    lower.includes("duplicate") ||
    lower.includes("exceeds") ||
    lower.includes("not belong") ||
    lower.includes("at least one")
  ) {
    return raw;
  }

  return fallback;
}

/**
 * The auth forms are the only place where the *cause* genuinely matters, so
 * the raw backend message is mapped to a friendly one with the field
 * attribution attached.
 */

/** True when the error is tRPC's UNAUTHORIZED, i.e. no valid session. */
export function isUnauthorized(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { data?: { code?: string } }).data?.code;
  if (code === "UNAUTHORIZED") return true;
  return messageOf(error).toLowerCase().includes("not logged in");
}
