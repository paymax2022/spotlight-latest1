import './globals.css';
import type { PropsWithChildren } from 'react';

/*
 * The admin console loads no webfont here. It used to pull Kumbh Sans from Google's font
 * loader, and that is the one thing this file cannot do and keep the template
 * studio honest: `globals.css` declares the family from `public/assets/fonts/KumbhSans.ttf`
 * — the identical bytes `frontend-web` installs into its renderer image — and a second
 * `@font-face` for the same family name makes the choice between them stylesheet order,
 * which is not a property anyone can test from the console. The self-hosted face is also
 * the offline one: the admin app runs in a VPC, and a Google Fonts request at build time is
 * a build that fails when the network does not answer.
 */

export const metadata = {
  title: 'Spotlight Admin',
};

export default function RootLayout({ children }: PropsWithChildren) {
  return (
    <html lang="en">
      <body style={{ margin: 0, fontFamily: "'Kumbh Sans', sans-serif" }}>
        {children}
      </body>
    </html>
  );
}
