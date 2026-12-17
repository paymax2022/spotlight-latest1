import type { ReactNode } from "react";
import SiteChrome from "@/components/layout/SiteChrome";

// Header unification: same Header1 + offcanvas as /about (see app/utility/layout).
// Covers /verify/certificate/[identifier]; the template's print rules leave the
// certificate body itself alone.
export default function VerifyLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SiteChrome />
      {children}
    </>
  );
}
