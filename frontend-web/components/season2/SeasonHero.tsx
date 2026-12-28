'use client';

import Image from 'next/image';
import SponsorMeetingBookingModal from '@/components/sponsor/SponsorMeetingBookingModal';
import { RegistrationTrigger } from './RegistrationPanel';
import { SceneStrip } from './MansionChapters';
import { MONTAGE_SIZES, SEASON2_IMG } from './content';

const MONTAGE = `${SEASON2_IMG}/mansion-hero.webp`;

export default function SeasonHero() {
  return (
    <section className="mansion-hero wrap" aria-labelledby="hero-title">
      <div className="mansion-heading">
        <div>
          <p className="eyebrow">
            <i></i> SPOTLIGHT REALITY TV <b></b> SEASON 01 RECAP
          </p>
          <h1 id="hero-title">
            Inside the
            <br />
            <em>Spotlight mansion.</em>
          </h1>
        </div>
        <div className="mansion-intro">
          <p>
            They came to compete. Then came the rehearsals, the house tasks, the battles and the goodbyes. Relive the
            season from inside the house.
          </p>
          <div className="actions">
            <a className="button orange" href="#mansion">
              Explore Season 1 <span aria-hidden="true">↓</span>
            </a>
            <RegistrationTrigger className="text-link">Season 2 registration</RegistrationTrigger>
            <SponsorMeetingBookingModal className="text-link">Sponsor Season 2</SponsorMeetingBookingModal>
          </div>
        </div>
      </div>

      <figure className="montage">
        {/* MONTAGE_SIZES states the scene-crop tile's 2090 px rasterized box, not this
            figure's own 1278 px, so the hero and the five chapter crops resolve to one
            derivative of one file. At a 1440 viewport that asks for w=2048, which Next
            clamps to the 1774 px source: 146,758 B served once, where the hero alone
            would have taken 90,040 B and PhotoBand still fetched the 303,810 B raw file. */}
        <Image
          src={MONTAGE}
          alt="Illustrative montage of mansion life, voice coaching, house tasks, group battles, a farewell and a live singer"
          width={1774}
          height={887}
          sizes={MONTAGE_SIZES}
          priority
          fetchPriority="high"
        />
      </figure>

      <SceneStrip />
    </section>
  );
}
