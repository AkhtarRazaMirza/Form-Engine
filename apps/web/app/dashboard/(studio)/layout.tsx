"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { useUser } from "~/hooks/api/auth";

/**
 * The builder deliberately escapes the workspace rail — a creation tool needs
 * the full viewport. Route groups give it separate chrome without changing any
 * URL.
 */
export default function StudioLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { user, isSignedOut, isLoading } = useUser();

  React.useEffect(() => {
    if (isSignedOut) router.replace("/login");
  }, [isSignedOut, router]);

  if (isLoading || !user) {
    return (
      <div className="flex h-dvh items-center justify-center bg-void">
        <div className="flex items-center gap-2.5 text-ink-4">
          <span className="size-1.5 animate-pulse rounded-full bg-brand" />
          <span className="mono-label">Loading</span>
        </div>
      </div>
    );
  }

  return <div className="h-dvh overflow-hidden bg-void">{children}</div>;
}
