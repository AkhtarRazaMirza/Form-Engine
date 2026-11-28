import test from "node:test";
import assert from "node:assert";
import {
  defaultCookieOption,
  resolveCookieOptions,
  SEVEN_DAYS,
  AUTHENTICATION_COOKIE_NAME,
  createCookieFactory,
  getCookieFactory,
  clearCookieFactory,
  setAuthenticationCookie,
  getAuthenticationCookie,
  clearAuthenticationCookie,
} from "./cookie";
import type { Request, Response } from "express";

test("Cookie Security: Default cookie options", () => {
  assert.strictEqual(defaultCookieOption.httpOnly, true, "Cookie must be httpOnly");
  assert.strictEqual(defaultCookieOption.path, "/", "Cookie path must be root /");
  assert.strictEqual(defaultCookieOption.sameSite, "lax", "Cookie sameSite must be lax by default");
  assert.strictEqual(defaultCookieOption.maxAge, SEVEN_DAYS, "Cookie maxAge must be 7 days in milliseconds");
  assert.strictEqual(SEVEN_DAYS, 7 * 24 * 60 * 60 * 1000, "SEVEN_DAYS calculation must equal 604,800,000 ms");
});

test("Cookie Security: resolveCookieOptions configurations", () => {
  // Development (isProd = false)
  const devLax = resolveCookieOptions("lax", false);
  assert.strictEqual(devLax.sameSite, "lax");
  assert.strictEqual(devLax.secure, false, "lax in development should have secure=false");

  const devStrict = resolveCookieOptions("strict", false);
  assert.strictEqual(devStrict.sameSite, "strict");
  assert.strictEqual(devStrict.secure, false, "strict in development should have secure=false");

  // Critical requirement: SameSite=none MUST enforce secure=true even in development
  const devNone = resolveCookieOptions("none", false);
  assert.strictEqual(devNone.sameSite, "none");
  assert.strictEqual(devNone.secure, true, "SameSite=none MUST enforce secure=true even in development");

  // Production (isProd = true)
  const prodLax = resolveCookieOptions("lax", true);
  assert.strictEqual(prodLax.sameSite, "lax");
  assert.strictEqual(prodLax.secure, true, "Production must always have secure=true");

  const prodStrict = resolveCookieOptions("strict", true);
  assert.strictEqual(prodStrict.sameSite, "strict");
  assert.strictEqual(prodStrict.secure, true, "Production must always have secure=true");

  const prodNone = resolveCookieOptions("none", true);
  assert.strictEqual(prodNone.sameSite, "none");
  assert.strictEqual(prodNone.secure, true, "Production SameSite=none must have secure=true");

  // Fallback for invalid/unsupported sameSite string
  const invalidFallback = resolveCookieOptions("invalid-value" as any, false);
  assert.strictEqual(invalidFallback.sameSite, "lax", "Invalid sameSite string must fallback to lax");
});

test("Cookie Security: Cookie factory creates cookie with correct properties", () => {
  let setCookieCall: { name: string; value: string; opts: unknown } | null = null;
  const mockRes = {
    cookie(name: string, value: string, opts: unknown) {
      setCookieCall = { name, value, opts };
    },
  } as unknown as Response;

  const createCookie = createCookieFactory(mockRes);
  createCookie("my-test-cookie", "my-test-value");

  assert.ok(setCookieCall, "Cookie function was called");
  assert.strictEqual((setCookieCall as { name: string }).name, "my-test-cookie");
  assert.strictEqual((setCookieCall as { value: string }).value, "my-test-value");
  assert.deepStrictEqual(
    (setCookieCall as { opts: unknown }).opts,
    defaultCookieOption,
    "Default options were passed"
  );
});

test("Cookie Security: Clear cookie factory clears with matching security options", () => {
  let clearCookieCall: { name: string; opts: unknown } | null = null;
  const mockRes = {
    clearCookie(name: string, opts: unknown) {
      clearCookieCall = { name, opts };
    },
  } as unknown as Response;

  const clearCookie = clearCookieFactory(mockRes);
  clearCookie("my-test-cookie");

  assert.ok(clearCookieCall, "Clear cookie function was called");
  assert.strictEqual((clearCookieCall as { name: string }).name, "my-test-cookie");

  const opts = (clearCookieCall as { opts: { path?: string; httpOnly?: boolean; sameSite?: string; secure?: boolean } }).opts;
  assert.strictEqual(opts.path, defaultCookieOption.path, "Clear options must match default path");
  assert.strictEqual(opts.httpOnly, defaultCookieOption.httpOnly, "Clear options must match default httpOnly");
  assert.strictEqual(opts.sameSite, defaultCookieOption.sameSite, "Clear options must match default sameSite");
  assert.strictEqual(opts.secure, defaultCookieOption.secure, "Clear options must match default secure");
});

test("Cookie Security: Authentication cookie helpers", () => {
  let createdCookie: { name: string; value: string } | null = null;
  let clearedCookie: string | null = null;

  const mockCtx = {
    createCookie(name: string, value: string) {
      createdCookie = { name, value };
    },
    getCookie(name: string) {
      return name === AUTHENTICATION_COOKIE_NAME ? "mock-jwt-token" : undefined;
    },
    clearCookie(name: string) {
      clearedCookie = name;
    },
  } as any;

  // Set authentication cookie
  setAuthenticationCookie(mockCtx, "jwt-token-12345");
  assert.deepStrictEqual(createdCookie, {
    name: AUTHENTICATION_COOKIE_NAME,
    value: "jwt-token-12345",
  });

  // Get authentication cookie
  const token = getAuthenticationCookie(mockCtx);
  assert.strictEqual(token, "mock-jwt-token");

  // Clear authentication cookie
  clearAuthenticationCookie(mockCtx);
  assert.strictEqual(clearedCookie, AUTHENTICATION_COOKIE_NAME);
});
