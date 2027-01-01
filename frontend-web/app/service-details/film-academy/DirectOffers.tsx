import type { PublicDirectOffer } from '@/src/server/services/academy/directEnrol';
import styles from './academy.module.css';
import { DirectEnrolPanel } from './DirectEnrolPanel';

/**
 * The direct-offer wall (spec §6): open, priced cohorts a visitor can pay for
 * on the spot. Rendered by the page from the catalogue's seventh read, so the
 * price, seats and terms version on each card are the same rows the enrol
 * endpoint will re-check server-side. `degraded` is its own copy, never a
 * silent empty wall.
 */
export function DirectOffers({ offers, degraded }: { offers: PublicDirectOffer[]; degraded: boolean }) {
  if (degraded) return <p className={styles.offerDegradedNote}>Live enrolment offers are temporarily unavailable.</p>;
  if (offers.length === 0) return null;
  return (
    <section className={styles.offerWall} aria-label="Direct enrolment offers">
      <h2>Enrol directly — pay online, start immediately</h2>
      <div className={styles.offerGrid}>
        {offers.map((o) => (
          <article key={o.offerId} className={styles.offerCard}>
            <h3>{o.areaLabel}</h3>
            <p className={styles.offerMeta}>
              {o.enrolClosesAt ? `Enrol closes ${new Date(o.enrolClosesAt).toLocaleDateString('en-NG', { day: 'numeric', month: 'short' })} · ` : ''}
              {o.seatsLeft == null ? 'Unlimited seats' : o.seatsLeft > 0 ? `${o.seatsLeft} seats left` : 'Sold out'}
            </p>
            <p className={styles.offerPrice}>₦{o.fullPayPriceNgn.toLocaleString('en-NG')}
              {o.instalments ? <span> or {o.instalments.count} × {o.instalments.frequency}</span> : null}
            </p>
            <DirectEnrolPanel offer={o} />
          </article>
        ))}
      </div>
    </section>
  );
}
