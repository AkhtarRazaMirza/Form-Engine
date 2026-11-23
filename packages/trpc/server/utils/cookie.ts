import type { CookieOptions, Response, Request } from "express";
import { TRPCContext } from "../context";

export const ONE_MINUTE = 60 * 1000; // milliseconds
export const ONE_HOUR = 60 * ONE_MINUTE;
export const ONE_DAY = 24 * ONE_HOUR;
export const SEVEN_DAYS = 7 * ONE_DAY;

/**
 * Resolves cookie options ensuring:
 * - SameSite=none enforces secure=true
 * - Production environments enforce secure=true
 * - SameSite defaults to lax if invalid or unspecified
 * - Clear cookie mirrors identical flags
 */
export function resolveCookieOptions(
    sameSiteEnv?: string,
    isProd?: boolean
): CookieOptions {
    const isProduction =
        isProd ??
        (process.env.NODE_ENV === "production" ||
            (process.env.NODE_ENV as string) === "prod" ||
            process.env.VERCEL === "1");

    const rawSameSite = sameSiteEnv ?? process.env.COOKIE_SAME_SITE;
    let sameSite: CookieOptions["sameSite"] = "lax";
    if (rawSameSite === "strict" || rawSameSite === "none" || rawSameSite === "lax") {
        sameSite = rawSameSite;
    }

    // Modern browsers mandate that SameSite=None MUST have Secure=true.
    // In production, Secure is always true.
    const secure = isProduction || sameSite === "none";

    return {
        path: "/",
        httpOnly: true,
        secure,
        sameSite,
        maxAge: SEVEN_DAYS, // 7 days (aligned with JWT 7-day expiration)
    };
}

export const defaultCookieOption: CookieOptions = resolveCookieOptions();

export function createCookieFactory(res: Response) {
    return function createCookie(
        name: string,
        value: string,
        opts: CookieOptions = defaultCookieOption
    ) {
        res.cookie(name, value, opts);
    };
}

export function getCookieFactory(req: Request) {
    return function getCookie(name: string) {
        return req.cookies?.[name];
    };
}

export function clearCookieFactory(res: Response) {
    const options = resolveCookieOptions();
    return function clearCookie(name: string) {
        res.clearCookie(name, {
            path: options.path,
            httpOnly: options.httpOnly,
            secure: options.secure,
            sameSite: options.sameSite,
        });
    };
}

// Authentication Cookie

export const AUTHENTICATION_COOKIE_NAME = "authentication-token";

export function setAuthenticationCookie(ctx: TRPCContext, accessToken: string) {
    ctx.createCookie(AUTHENTICATION_COOKIE_NAME, accessToken);
}

export function getAuthenticationCookie(ctx: TRPCContext) {
    return ctx.getCookie(AUTHENTICATION_COOKIE_NAME);
}

export function clearAuthenticationCookie(ctx: TRPCContext) {
    ctx.clearCookie(AUTHENTICATION_COOKIE_NAME);
}
