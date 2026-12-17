'use client';

import { useEffect, useState } from 'react';
import Header1 from '@/components/layout/header/Header1';
import Offcanvas from '@/components/layout/Offcanvas';
import Search from '@/components/layout/Search';
import BackToTop from '@/components/elements/BackToTop';
import { isDrawerOpen } from '@/components/marketing/DrawerEnhancement';

/**
 * The site-wide template header (Header1 + Offcanvas + Search + BackToTop —
 * what <Layout> draws on the /about-style pages), rendered WITHOUT the Layout
 * wrapper so pages that keep their own scoped body markup (.sp-season2,
 * .sp-hub, the bare app/* screens) can mount the chrome beside it. The
 * component-level import is deliberate: scoped page CSS must never restyle the
 * template nav, exactly like <Layout> putting the header beside the page div,
 * not inside it. Every page now carries this chrome — the marketing drawers it
 * replaced are retired.
 */
export default function SiteChrome() {
  const [scroll, setScroll] = useState(false);
  const [isOffCanvas, setOffCanvas] = useState(() => isDrawerOpen('offcanvas'));
  const [isSearch, setSearch] = useState(false);

  useEffect(() => {
    const onScroll = () => {
      const next = window.scrollY > 100;
      setScroll((prev) => (prev === next ? prev : next));
    };
    onScroll();
    window.addEventListener('scroll', onScroll);
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <>
      <Offcanvas isOffCanvas={isOffCanvas} handleOffCanvas={() => setOffCanvas((v) => !v)} />
      <Header1
        scroll={scroll}
        onePageNav={false}
        handleOffCanvas={() => setOffCanvas((v) => !v)}
        handleSearch={() => setSearch((v) => !v)}
      />
      {/* main.css makes #header-sticky position:fixed once scrolled, which drops
          it out of flow and yanks the page up by its own height mid-scroll —
          enough to hide the top of any section an anchor jump lands on. This
          spacer appears in the same render the class does, so the flow height
          never changes. */}
      {scroll && <div className="site-header-spacer" aria-hidden="true" />}
      <Search isSearch={isSearch} handleSearch={() => setSearch((v) => !v)} />
      <BackToTop />
    </>
  );
}
