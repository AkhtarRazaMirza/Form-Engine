import type { CreateExpressContextOptions } from '@trpc/server/adapters/express'
import { createCookieFactory, getCookieFactory, clearCookieFactory } from './utils/cookie'

export interface TRPCCtxUser {
    id: string
}

export interface TRPCContext {
    createCookie: ReturnType<typeof createCookieFactory>,
    getCookie: ReturnType<typeof getCookieFactory>,
    clearCookie: ReturnType<typeof clearCookieFactory>,

    user?: TRPCCtxUser
    nodeEnv?: string

}

export async function createContext({
    req, res
}: CreateExpressContextOptions): Promise<TRPCContext> {
    const localsNodeEnv =
        res && typeof res === "object" && "locals" in res && res.locals && typeof res.locals.__nodeEnv === "string"
            ? (res.locals.__nodeEnv as string)
            : undefined;

    const ctx: TRPCContext = {
        createCookie: createCookieFactory(res),
        getCookie: getCookieFactory(req),
        clearCookie: clearCookieFactory(res),
        user: undefined,
        nodeEnv: localsNodeEnv ?? process.env.NODE_ENV,
    }

    return ctx
}
export type Context = Awaited<ReturnType<typeof createContext>>;
