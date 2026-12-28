import { notFound } from 'next/navigation';
import Layout from "@/components/layout/Layout"
import ServicePageTemplate from '@/src/components/spotlight/ServicePageTemplate';
import { services, serviceBySlug } from '@/src/data/services';

export async function generateStaticParams() {
  return services.map((service) => ({ slug: service.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  // `params` is a Promise in Next 16; reading `.slug` off it yields undefined, which
  // made every /services/<slug> page 404. Proven in tests/unit/routing/dynamic-params.spec.ts.
  const { slug } = await params;
  const service = serviceBySlug[slug];
  if (!service) {
    return {};
  }

  return {
    title: `${service.title} | Spotlight Talent Hunt & Creative Empowerment Platform`,
    description: service.summary,
    openGraph: {
      title: `${service.title} | Spotlight`,
      description: service.summary,
    },
    keywords: ['Spotlight', service.title, service.category, 'youth empowerment', 'creative economy'],
  };
}

export default async function ServiceDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const service = serviceBySlug[slug];
  if (!service) notFound();

  return (
    <Layout headerStyle={1} footerStyle={1} onePageNav={false} breadcrumbTitle={null} breadcrumbClassName={undefined} breadcrumbPadding={undefined}>
      <ServicePageTemplate service={service} />
    </Layout>
  );
}
