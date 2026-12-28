import Link from 'next/link';
import Image from 'next/image';
import type { ServiceItem } from '@/src/data/services';
import { serviceBySlug } from '@/src/data/services';
import ServiceInquiryForm from './ServiceInquiryForm';

export default function ServicePageTemplate({ service }: { service: ServiceItem }) {
  const related = service.relatedServices
    .map((slug) => serviceBySlug[slug])
    .filter(Boolean)
    .slice(0, 3) as ServiceItem[];
  // Hoisted so the JSX branch narrows it: ServiceItem declares `bannerImage?: string`,
  // and a bare img element tolerated an undefined src where next/image's `src` prop
  // does not.
  const banner = service.bannerImage;
  const hasServiceBanner = Boolean(banner);

  return (
    <div>
      <section className={`relative overflow-hidden px-4 md:px-8 ${hasServiceBanner ? 'min-h-[320px] md:min-h-[520px]' : 'py-20 md:py-28'}`}>
        {banner ? (
          // `fill` because the section, not the artwork, sets the box: the element is
          // `absolute inset-0 h-full w-full` and measured at exactly 100vw x 320px
          // (<md) or 520px (>=md) at every viewport from 360 to 1920. The five banners
          // are 535,878 / 10,244 / 1,996,381 / 1,245,569 / 164,475 = 3,952,547 B raw,
          // and a real first visit to each route downloads 30,534 / 716 / 134,868 /
          // 73,460 / 15,790 = 255,368 B of image/webp at a 1440 viewport (-93.5 %) and
          // 113,908 B at 390 (-97.1 %) — /tmp/wire-bytes.mjs against a built container,
          // raw control on :3103 vs this conversion on :3104. The bytes are WebP because
          // that is what an image/webp Accept header gets: the same w=1440 request
          // without it returns image/png at 455,525 B for stem.png, so curling the
          // optimizer without an Accept header overstates a derivative 3x. Next clamps a
          // derivative to the source's own width, so the two art assets narrower than the
          // box (672x705, 760x470) do not pay for upscaling, and ring.png (247x271)
          // returns the identical 15,790 B at both widths.
          // See tests/unit/perf/image-optimizer-sites.spec.ts.
          <Image
            src={banner}
            alt={`${service.title} banner`}
            fill
            sizes="100vw"
            className="object-cover"
            priority
            fetchPriority="high"
          />
        ) : (
          <>
            <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(212,168,67,0.18),transparent_45%)]" />
            <div className="max-w-6xl mx-auto relative">
              <p className="section-label">{service.category}</p>
              <h1 className="font-display text-4xl md:text-6xl text-foreground mt-4 max-w-4xl">{service.heroTitle}</h1>
              <p className="text-foreground/70 text-lg mt-5 max-w-3xl leading-relaxed">{service.heroSubtitle}</p>
              <div className="mt-8 flex flex-wrap gap-3">
                <Link href="/contact" className="btn-primary text-xs py-3 px-6">{service.ctaPrimary}</Link>
                <Link href="/services" className="btn-outline text-xs py-3 px-6">Explore All Services</Link>
              </div>
            </div>
          </>
        )}
      </section>

      <section className="max-w-6xl mx-auto px-4 md:px-8 py-10 grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="glass-card rounded-md p-6">
          <h2 className="font-display text-2xl text-foreground">Who This Is For</h2>
          <ul className="mt-4 space-y-2 text-foreground/70 text-sm">
            {service.audience.map((item) => (
              <li key={item}>• {item}</li>
            ))}
          </ul>
        </div>
        <div className="glass-card rounded-md p-6">
          <h2 className="font-display text-2xl text-foreground">What Spotlight Delivers</h2>
          <ul className="mt-4 space-y-2 text-foreground/70 text-sm">
            {service.deliverables.map((item) => (
              <li key={item}>• {item}</li>
            ))}
          </ul>
        </div>
      </section>

      <section className="max-w-6xl mx-auto px-4 md:px-8 py-8 grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="glass-card rounded-md p-6">
          <h3 className="font-display text-xl text-foreground">How It Works</h3>
          <ol className="mt-4 space-y-2 text-sm text-foreground/70">
            {service.process.map((item) => (
              <li key={item}>• {item}</li>
            ))}
          </ol>
        </div>
        <div className="glass-card rounded-md p-6">
          <h3 className="font-display text-xl text-foreground">Benefits</h3>
          <ul className="mt-4 space-y-2 text-sm text-foreground/70">
            {service.benefits.map((item) => (
              <li key={item}>• {item}</li>
            ))}
          </ul>
        </div>
        <div className="glass-card rounded-md p-6">
          <h3 className="font-display text-xl text-foreground">Expected Outcomes</h3>
          <ul className="mt-4 space-y-2 text-sm text-foreground/70">
            {service.outcomes.map((item) => (
              <li key={item}>• {item}</li>
            ))}
          </ul>
        </div>
      </section>

      <section className="max-w-6xl mx-auto px-4 md:px-8 py-8">
        <ServiceInquiryForm formType={service.formType} serviceName={service.title} />
      </section>

      <section className="max-w-6xl mx-auto px-4 md:px-8 py-6">
        <div className="glass-card rounded-md p-6">
          <h3 className="font-display text-2xl text-foreground">Frequently Asked Questions</h3>
          <div className="mt-4 space-y-3">
            {service.faq.map((item) => (
              <div key={item.q} className="border-b border-border pb-3">
                <p className="text-foreground font-semibold text-sm">{item.q}</p>
                <p className="text-foreground/70 text-sm mt-1">{item.a}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="max-w-6xl mx-auto px-4 md:px-8 py-8 pb-16">
        <h3 className="font-display text-2xl text-foreground">Related Services</h3>
        <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
          {related.map((item) => (
            <Link key={item.slug} href={`/services/${item.slug}`} className="glass-card rounded-md p-5 hover:border-gold transition-colors">
              <p className="text-foreground font-semibold">{item.title}</p>
              <p className="text-sm text-foreground/60 mt-2">{item.summary}</p>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
