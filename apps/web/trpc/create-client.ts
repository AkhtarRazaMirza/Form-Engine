import { httpLink, httpBatchStreamLink } from "@repo/trpc/client";
import { env } from "~/env.js";

interface CreateTRPCHttpBatchClientClientOpts {
  enableStreaming?: boolean;
}

function getBaseUrl(): string {
  // In the browser, use empty string to make same-origin requests (e.g. /trpc),
  // unless an explicit NEXT_PUBLIC_API_URL is configured.
  if (typeof window !== "undefined") {
    if (env.NEXT_PUBLIC_API_URL) {
      return env.NEXT_PUBLIC_API_URL.replace(/\/+$/, "");
    }
    return "";
  }

  // On the server (SSR, RSC, Server Actions, Route Handlers):
  // 1. Prioritize internal service binding injected by Vercel
  if (process.env.API_URL) {
    return process.env.API_URL.replace(/\/+$/, "");
  }

  // 2. Fall back to public API URL if available
  if (env.NEXT_PUBLIC_API_URL) {
    return env.NEXT_PUBLIC_API_URL.replace(/\/+$/, "");
  }

  // 3. Fallback for local development
  return "http://localhost:8000";
}

const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;

export const createTRPCHttpBatchClientClient = (opts?: CreateTRPCHttpBatchClientClientOpts) => {
  const c = opts?.enableStreaming ? httpBatchStreamLink : httpLink;

  const base = getBaseUrl();
  const url = base
    ? base.endsWith("/trpc")
      ? base
      : `${base}/trpc`
    : "/trpc";

  return c({
    url,
    fetch(requestUrl, options) {
      if (typeof AbortController === "undefined") {
        return fetch(requestUrl, {
          ...options,
          credentials: "include",
        });
      }

      const controller = new AbortController();
      const upstreamSignal = options?.signal;
      const onUpstreamAbort = () => controller.abort();

      if (upstreamSignal) {
        if (upstreamSignal.aborted) {
          controller.abort();
        } else {
          upstreamSignal.addEventListener("abort", onUpstreamAbort, { once: true });
        }
      }

      const timeoutId = globalThis.setTimeout(() => {
        controller.abort();
      }, DEFAULT_REQUEST_TIMEOUT_MS);

      return fetch(requestUrl, {
        ...options,
        signal: controller.signal,
        credentials: "include",
      }).finally(() => {
        globalThis.clearTimeout(timeoutId);
        upstreamSignal?.removeEventListener("abort", onUpstreamAbort);
      });
    },
  });
};
