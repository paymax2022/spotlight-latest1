import MapPin from 'lucide-react-native/icons/map-pin';
import QrCode from 'lucide-react-native/icons/qr-code';
import User from 'lucide-react-native/icons/user';
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Colors, Radius, Spacing, Typography, brandFont } from '@/constants/tokens';
import QrCodeView from '@/components/QrCodeView';
import { EventsInk, EventRadius, EventShadow } from '../design/tokens';
import { TICKET_STATE_BADGE } from '../constants/events.constants';
import { dateParts } from '../design/discovery';
import EventArt from './EventArt';
import type { Ticket, EventDetail } from '../types';

/**
 * The kit's `.pass`: a full-bleed photo head, a padded body whose first line is a
 * letterspaced accent eyebrow, then the title, the when/where block and the holder,
 * closed by a dashed "tear" line that carries the code.
 *
 * Two places the kit is a demo and this is a product, so the shape is kept and the
 * content is swapped:
 *
 * - The kit's eyebrow reads "DEMO PASS · NO ADMISSION". Here it names the tier,
 *   because this QR really does open a door.
 * - The kit's tear shows a QR *glyph*; the real screen renders the rotating token
 *   (`useTicketToken` polls under the server's 30s RotateTTL) and the credential id
 *   beside it, which is what a steward's scanner and a manual fallback both need.
 *
 * The state badge is not decoration either: a USED, CANCELLED or TRANSFERRED pass
 * must not look like an entry ticket, and the code is dimmed with a label rather
 * than left bright and unscannable.
 */
interface Props {
  ticket: Ticket;
  /** Event context — the backend Ticket carries only ids, not display fields. */
  event?: EventDetail;
  tierName?: string;
  /** The rotating QR payload (changes every few seconds for anti-screenshot). */
  qrPayload?: string;
  showQr?: boolean;
}

const HEAD_HEIGHT = 165;

export default function TicketPass({ ticket, event, tierName, qrPayload, showQr = true }: Props) {
  const meta = TICKET_STATE_BADGE[ticket.state] ?? TICKET_STATE_BADGE.ISSUED;
  const inactive = ticket.state !== 'ISSUED';
  const parts = dateParts(event?.starts_at);
  const holder = ticket.attendee_name ?? 'Name at the door';

  return (
    <View style={styles.wrap}>
      <EventArt
        eventId={event?.id ?? ticket.event_id}
        category={event?.category}
        bannerUrl={event?.banner_url}
        style={styles.head}
        minSide={HEAD_HEIGHT}
        accessibilityLabel={event?.title ?? 'Event artwork'}
      >
        <View style={[styles.badge, { backgroundColor: meta.bg }]}>
          <Text style={[styles.badgeText, { color: meta.color }]}>{meta.label}</Text>
        </View>
      </EventArt>

      <View style={styles.body}>
        <Text style={styles.eyebrow} numberOfLines={1}>{(tierName ?? 'Ticket').toUpperCase()}</Text>
        <Text style={styles.title}>{event?.title ?? 'Your ticket'}</Text>

        <Text style={styles.when}>
          {parts.valid ? `${parts.line} WAT` : 'Date to be confirmed'}
          {'\n'}
          {event?.venue || 'Venue to be confirmed'}
        </Text>

        <View style={styles.holderRow}>
          <User size={14} color={EventsInk.muted} strokeWidth={1.9} />
          <Text style={styles.holder} numberOfLines={1}>{holder}</Text>
        </View>
        {event ? (
          <View style={styles.holderRow}>
            <MapPin size={14} color={EventsInk.muted} strokeWidth={1.9} />
            <Text style={styles.holder} numberOfLines={1}>{[event.city, event.venue_address].filter(Boolean).join(' · ') || event.venue}</Text>
          </View>
        ) : null}

        {showQr ? (
          <View style={styles.tear}>
            {inactive ? (
              <View style={styles.qrWrap}>
                <View style={styles.qrDim}>
                  <QrCodeView payload={ticket.credential_id} size={150} fill={EventsInk.text} />
                </View>
                <View style={styles.qrOverlay}><Text style={styles.qrOverlayText}>{meta.label}</Text></View>
              </View>
            ) : (
              <QrCodeView payload={qrPayload ?? ticket.credential_id} size={150} fill={EventsInk.text} />
            )}
            <Text style={styles.rotating}>
              {inactive ? 'This pass will not scan' : 'Code refreshes every 30 seconds'}
            </Text>
            <View style={styles.refRow}>
              <QrCode size={14} color={EventsInk.accent} strokeWidth={1.9} />
              <Text style={styles.ref} numberOfLines={1}>{ticket.credential_id}</Text>
            </View>
          </View>
        ) : null}

        {ticket.state === 'TRANSFERRED' ? (
          <Text style={styles.transferNote}>This ticket has been transferred to another user.</Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { backgroundColor: EventsInk.paper, borderRadius: EventRadius.cover, overflow: 'hidden', ...EventShadow.pass },
  head: { height: HEAD_HEIGHT, backgroundColor: EventsInk.surfaceRaised },
  badge: { position: 'absolute', top: 11, right: 11, paddingHorizontal: 10, paddingVertical: 5, borderRadius: Radius.full },
  badgeText: { ...Typography.labelSm, fontWeight: '700' as const },
  body: { padding: 18, gap: Spacing.sm },
  // .pass small — the accent eyebrow that tells you which tier you are holding.
  eyebrow: { fontFamily: brandFont('700'), fontSize: 11.5, letterSpacing: 0.5, color: EventsInk.accent },
  title: { ...Typography.headlineMd, letterSpacing: 24 * -0.02, color: EventsInk.text },
  when: { ...Typography.bodyMd, color: EventsInk.muted, lineHeight: 22 },
  holderRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  holder: { ...Typography.bodySm, color: EventsInk.text, flexShrink: 1 },
  tear: { marginTop: 10, paddingTop: 14, borderTopWidth: 1, borderTopColor: EventsInk.edge, borderStyle: 'dashed', alignItems: 'center', gap: Spacing.sm },
  qrWrap: { alignItems: 'center', gap: Spacing.sm },
  qrDim: { opacity: 0.28 },
  qrOverlay: { position: 'absolute', top: '42%', backgroundColor: EventsInk.text, paddingHorizontal: 16, paddingVertical: 8, borderRadius: Radius.full },
  qrOverlayText: { ...Typography.labelMd, color: Colors.onPrimary },
  rotating: { ...Typography.caption, color: EventsInk.muted },
  refRow: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'stretch', justifyContent: 'center' },
  ref: { ...Typography.labelMd, color: EventsInk.text, letterSpacing: 1, flexShrink: 1 },
  transferNote: { ...Typography.bodySm, color: Colors.error },
});
