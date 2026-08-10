import { httpLink, httpBatchStreamLink } from "@repo/trpc/client";
import { env } from "~/env.js";

interface CreateTRPCHttpBatchClientClientOpts {
  enableStreaming?: boolean;
}

export const createTRPCHttpBatchClientClient = (opts?: CreateTRPCHttpBatchClientClientOpts) => {
  const c = opts?.enableStreaming ? httpBatchStreamLink : httpLink;

  // NEXT_PUBLIC_API_URL is the API origin (e.g. http://localhost:8000, with or
  // without a trailing slash). Normalize it into the full tRPC endpoint, keeping
  // any existing "/trpc" suffix intact, so the result is exactly http://host/trpc
  // — never //trpc or /trpc/trpc.
  const apiBase = (env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000/trpc").replace(/\/+$/, "");
  const url = apiBase.endsWith("/trpc") ? apiBase : `${apiBase}/trpc`;

  return c({
    url,
    fetch(url, options) {
      return fetch(url, {
        ...options,
        credentials: "include",
      });
    },
  });
};
