import type { ReactNode } from "react";
import SiteChrome from "@/components/layout/SiteChrome";

// Header unification: same Header1 + offcanvas as /about (see app/utility/layout).
// EarnLandingPage's bespoke brand/nav header was dropped from the component —
// this chrome is the site nav now; the "Demo account" chip stays in-page.
export default function EarnLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SiteChrome />
      {children}
    </>
  );
}
