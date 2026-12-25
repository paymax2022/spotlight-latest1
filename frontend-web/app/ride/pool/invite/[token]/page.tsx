import PoolInviteClient from './PoolInviteClient';

// Thin server-component wrapper: this Next.js version resolves route params
// as a Promise (see the sibling API route's ctx.params, and app/vote-link/[token]/page.tsx),
// so the actual page logic (fetch, seat/price rendering, deep-link attempt, state)
// lives in a client component that takes the resolved token as a plain string prop.
//
// Nothing is fetched here on purpose. The server render is byte-identical whatever the
// token is, so a link-preview crawler or an OG bot cannot enumerate pool contents by
// watching this HTML — and it cannot spend the single-use token before the recipient taps.
export default async function PoolInvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <PoolInviteClient token={token} />;
}
