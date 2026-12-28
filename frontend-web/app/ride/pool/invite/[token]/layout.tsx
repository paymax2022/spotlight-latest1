import type { ReactNode } from "react";
import SiteChrome from "@/components/layout/SiteChrome";

// Same chrome as the other public share landing pages (app/vote-link/[token]/layout.tsx):
// a rider arriving from a WhatsApp link should land inside the Spotlight site, not on a
// blank sheet that looks like a phishing page.
export default function PoolInviteLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SiteChrome />
      {children}
    </>
  );
}
