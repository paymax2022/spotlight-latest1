import type { ReactNode } from "react";
import SiteChrome from "@/components/layout/SiteChrome";

// Header unification: same Header1 + offcanvas as /about (see app/utility/layout).
// Sign-up lives on this route too (?tab=signup), so auth screens keep the
// Apply Now / Sign In affordances the offcanvas already carries.
export default function LoginLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SiteChrome />
      {children}
    </>
  );
}
