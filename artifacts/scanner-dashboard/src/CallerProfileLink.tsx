import { ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import { callerProfileHref } from "./callerProfileLinks";

export default function CallerProfileLink({ profileId, children }: {
  profileId?: number | null;
  children: ReactNode;
}) {
  const href = callerProfileHref(profileId);
  if (!href) return <span>{children}</span>;
  return <a href={href} className="scanny-caller-link" title="Open caller profile">
    {children}<ArrowUpRight className="ml-0.5 inline h-3 w-3 align-middle" aria-hidden="true" />
  </a>;
}
