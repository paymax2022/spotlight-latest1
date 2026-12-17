import type { ReactNode } from "react";
import SiteChrome from "@/components/layout/SiteChrome";

// Header unification: same Header1 + offcanvas as /about (see app/utility/layout).
export default function ArtistOpenMicDashboardLayout({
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
