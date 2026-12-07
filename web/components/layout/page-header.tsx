import type { ReactNode } from "react";

import ModeToggle from "@/components/layout/mode-toggle";
import { Button } from "@/components/ui/button";

export default function PageHeader({
  title,
  subtitle,
  icon,
  linkHref,
  linkLabel,
}: {
  title: string;
  subtitle: string;
  icon: ReactNode;
  linkHref: string;
  linkLabel: string;
}) {
  return (
    <header className="border-b bg-card">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex size-9 items-center justify-center rounded-lg border bg-muted/50">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="size-4.5 text-foreground"
            >
              {icon}
            </svg>
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight">{title}</h1>
            <p className="text-xs text-muted-foreground">{subtitle}</p>
          </div>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <Button variant="outline" size="sm" asChild>
            <a href={linkHref}>{linkLabel}</a>
          </Button>
          <ModeToggle />
        </div>
      </div>
    </header>
  );
}
