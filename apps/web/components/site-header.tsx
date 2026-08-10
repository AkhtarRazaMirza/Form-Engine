"use client"

import { usePathname } from "next/navigation"
import { Separator } from "~/components/ui/separator"
import { SidebarTrigger } from "~/components/ui/sidebar"

function getBreadcrumb(pathname: string) {
  if (pathname.includes("/submissions")) return "Submissions";
  if (pathname.includes("/dashboard/forms/")) return "Form Builder";
  if (pathname === "/dashboard/forms") return "Forms";
  return "Overview";
}

export function SiteHeader() {
  const pathname = usePathname();
  const section = getBreadcrumb(pathname);

  return (
    <header className="flex h-(--header-height) shrink-0 items-center gap-2 border-b bg-background/50 backdrop-blur-xs transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-(--header-height)">
      <div className="flex w-full items-center gap-1.5 px-4 lg:gap-2 lg:px-6">
        <SidebarTrigger className="-ml-1" />
        <Separator
          orientation="vertical"
          className="mx-2 data-[orientation=vertical]:h-4"
        />
        <div className="flex items-center gap-1.5 text-xs font-medium">
          <span className="text-muted-foreground">FormBuilder</span>
          <span className="text-muted-foreground/40">/</span>
          <span className="text-foreground font-semibold">{section}</span>
        </div>
      </div>
    </header>
  );
}
