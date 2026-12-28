import Image from 'next/image';

export default function Breadcrumb({ breadcrumbTitle, className = "", headingPadding }) {
    return (
        <>
            <div className={`breadcrumb-wrapper banner-wrapper ${className}`.trim()}>
                <div className="page-heading" style={headingPadding ? { padding: headingPadding } : undefined}>
                    {/* banner-home.png is 1,266,120 B raw at 1280x480, and this
                        component is the banner on every route that passes a
                        breadcrumbTitle to Layout — 29 of the 87 crawled routes.
                        Measured with /tmp/img-geom.mjs on the built container, the
                        strip paints the full viewport wide (1440x420 at 1440,
                        390x146 at 390, top at 140/92 px), so `100vw` is the real
                        box rather than a guess. `fetchPriority="high"` is written
                        out because Next 16.4.6 no longer derives it from
                        `priority`: getImgProps only forwards an explicit prop,
                        and priority's SSR effect is the <link rel="preload">.
                        Geometry stays with the stylesheet:
                        next/image emits only width/height *attributes* here (no
                        inline sizing), and src/styles/tailwind.css:1127 already
                        pins `.banner-wrapper .page-heading img` to
                        width/height 100% with object-fit cover. */}
                    <Image
                        src="/assets/img/shape/banner-home.png"
                        alt={`${breadcrumbTitle} banner`}
                        width={1280}
                        height={480}
                        sizes="100vw"
                        priority
                        fetchPriority="high"
                    />
                </div>
            </div>

        </>
    )
}
