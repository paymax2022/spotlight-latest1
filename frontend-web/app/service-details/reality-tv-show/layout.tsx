import type { Metadata } from 'next';

const title = 'Spotlight Reality TV Show | From your state to the national stage';
const description =
  'How the Spotlight reality TV show runs: statewide auditions, regional contests, the mansion and bootcamp, the national finale and the industry pathways that follow.';

export const metadata: Metadata = {
  title,
  description,
  openGraph: {
    title,
    description,
    images: [
      {
        // The same file the hero uses. This route used to keep its own copy under
        // /assets/reality-tv-show/; that directory is gone, and an OG image pointing at
        // a deleted file fails silently for every crawler that never sees the page HTML.
        url: '/assets/img/landing/music.webp',
        width: 1536,
        height: 1024,
        alt: 'A Spotlight performer sings into a microphone on stage.',
      },
    ],
  },
};

export default function RealityTvShowLayout({ children }: { children: React.ReactNode }) {
  return children;
}
