import type { ReactNode } from "react";
import SiteChrome from "@/components/layout/SiteChrome";

// Header unification: same Header1 + offcanvas as /about (see app/utility/layout).
export default function OpenMicDashboardLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <>
      <SiteChrome />
      {children}
    </>
  );
}
