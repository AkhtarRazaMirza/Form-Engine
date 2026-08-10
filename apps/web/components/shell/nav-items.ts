import { Inbox, LayoutGrid, Settings, SquareStack, type LucideIcon } from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Nested routes that should still light this item up. */
  match: (pathname: string) => boolean;
}

export const NAV_ITEMS: NavItem[] = [
  {
    href: "/dashboard",
    label: "Overview",
    icon: LayoutGrid,
    match: (p) => p === "/dashboard",
  },
  {
    href: "/dashboard/forms",
    label: "Forms",
    icon: SquareStack,
    match: (p) => p.startsWith("/dashboard/forms"),
  },
  {
    href: "/dashboard/responses",
    label: "Responses",
    icon: Inbox,
    match: (p) => p.startsWith("/dashboard/responses"),
  },
  {
    href: "/dashboard/settings",
    label: "Settings",
    icon: Settings,
    match: (p) => p.startsWith("/dashboard/settings"),
  },
];

export function isNavItemActive(item: NavItem, pathname: string): boolean {
  return item.match(pathname);
}
