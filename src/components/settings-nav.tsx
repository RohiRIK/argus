"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { IconSettings, IconPlug, IconUsers, IconSpark, IconCloud, IconKey } from "@/components/icons";
import { cn } from "@/lib/utils";

const TABS = [
  { href: "/settings", label: "General", icon: IconSettings, exact: true },
  { href: "/settings/recipients", label: "Recipients", icon: IconUsers, exact: false },
  { href: "/settings/integrations", label: "Integrations", icon: IconPlug, exact: false },
  { href: "/settings/ai", label: "AI", icon: IconSpark, exact: false },
  { href: "/settings/backups", label: "Backups", icon: IconCloud, exact: false },
  { href: "/settings/api", label: "API", icon: IconKey, exact: false },
];

export function SettingsNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Settings" className="mb-6 flex flex-wrap gap-x-4 border-b border-border/60 sm:gap-x-6">
      {TABS.map(({ href, label, icon: Icon, exact }) => {
        const active = exact ? pathname === href : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? (pathname === href ? "page" : "location") : undefined}
            data-testid={`settings-tab-${href === "/settings" ? "general" : href.split("/").pop()}`}
            className={cn(
              "-mb-px flex items-center gap-2 border-b-2 px-1 py-2.5 text-sm font-medium transition-colors duration-200",
              active
                ? "border-accent text-fg"
                : "border-transparent text-fg-muted hover:text-fg",
            )}
          >
            <Icon className="h-4 w-4" />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
