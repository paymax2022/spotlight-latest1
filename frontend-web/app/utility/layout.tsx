import type { ReactNode } from "react";
import SiteChrome from "@/components/layout/SiteChrome";

// Header unification: every page carries the same Header1 + right-edge
// offcanvas hamburger as /about. The chrome lives in the segment layout so
// the page's own markup and state branches stay untouched. Covers
// /utility/receipt/[id] too — one site header, printable pages included.
export default function UtilityLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SiteChrome />
      {children}
    </>
  );
}
