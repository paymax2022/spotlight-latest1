import Layout from '@/components/layout/Layout';
import RestaurantCheckoutClient from '@/src/components/restaurant/RestaurantCheckoutClient';
import { featureFlags } from '@/src/lib/feature-flags';

export const dynamic = 'force-dynamic';

export default function RestaurantCheckoutPage() {
  // Read the gate here, in the server component: featureFlags is a strict
  // `process.env[X] === 'true'` read, and a client bundle would have inlined it
  // at build time instead of answering for the runtime process that actually
  // serves the 503. `dynamic = 'force-dynamic'` above is what keeps this honest
  // — a statically rendered page would freeze the flag for every visitor.
  const cardEnabled = featureFlags.restaurantPaystackCheckout();
  return (
    <Layout
      headerStyle={1}
      footerStyle={2}
      onePageNav={null}
      breadcrumbTitle="Checkout"
      breadcrumbClassName=""
      breadcrumbPadding={undefined}
    >
      <section className="about-section section-padding fix">
        <div className="container">
          <RestaurantCheckoutClient cardEnabled={cardEnabled} />
        </div>
      </section>
    </Layout>
  );
}
