"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LogOut, Settings, User } from "lucide-react";
import { toast } from "sonner";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { InitialsAvatar } from "~/components/shell/brand";
import { useSignOut, useUser } from "~/hooks/api/auth";
import { cn } from "~/lib/utils";

export function UserMenu({ collapsed = false }: { collapsed?: boolean }) {
  const router = useRouter();
  const { user } = useUser();
  const { signOutAsync } = useSignOut();
  const [signingOut, setSigningOut] = React.useState(false);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await signOutAsync();
    } catch {
      // The cookie may already be gone; either way the user wants out, so the
      // redirect happens regardless.
      toast.error("Signed out locally, but the server didn't confirm.");
    } finally {
      router.replace("/login");
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          "group flex w-full items-center gap-2.5 rounded-md border border-transparent p-1.5 text-left",
          "transition-colors duration-[120ms] ease-swift",
          "hover:border-hairline hover:bg-raised",
          "focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2",
          collapsed && "justify-center",
        )}
        aria-label="Account menu"
      >
        <InitialsAvatar name={user?.fullName} />
        {!collapsed && (
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium text-ink">
              {user?.fullName ?? "…"}
            </span>
            <span className="block truncate text-[11px] text-ink-4">{user?.email ?? ""}</span>
          </span>
        )}
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" side="top" className="w-56">
        <div className="border-b border-hairline px-2 pb-2.5 pt-1.5">
          <p className="truncate text-[13px] font-medium text-ink">{user?.fullName ?? "—"}</p>
          <p className="truncate text-[11px] text-ink-4">{user?.email ?? ""}</p>
        </div>

        <DropdownMenuItem asChild>
          <Link href="/dashboard/settings">
            <User />
            Profile
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/dashboard/settings#preferences">
            <Settings />
            Preferences
          </Link>
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault();
            void handleSignOut();
          }}
          disabled={signingOut}
          className="text-danger focus:text-danger"
        >
          <LogOut />
          {signingOut ? "Signing out…" : "Sign out"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
