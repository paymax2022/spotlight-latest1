import BadgeCheck from 'lucide-react-native/icons/badge-check';
import MapPin from 'lucide-react-native/icons/map-pin';
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import RankBadge from './RankBadge';
import VoteButton from './VoteButton';
import RankMovementBadge from './RankMovementBadge';
import ContestantImage from './ContestantImage';
import { formatVoteCount } from '../utils/voteFormatters';
import { cardLocality } from '../utils/rosterLocality';
import type { Contestant } from '../types/voting.types';

interface Props {
  contestant: Contestant;
  onPress: () => void;
  onVote: () => void;
  isVoting?: boolean;
}

export default function ContestantCard({ contestant, onPress, onVote, isVoting }: Props) {
  // Most specific locality the row carries: on a local contest the voter is checking
  // the quarter, and a roster from before the village tier falls back to the state.
  const locality = cardLocality(contestant);
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.card, shadow1, pressed && styles.pressed]}
    >
      <View style={styles.imageWrap}>
        <ContestantImage
          value={contestant.photo}
          style={styles.image}
          accessibilityLabel={contestant.stageName ?? contestant.name}
          fallback={
            <View style={[styles.image, styles.photoPlaceholder]}>
              <Text style={styles.placeholderInitial}>
                {(contestant.stageName ?? contestant.name).charAt(0).toUpperCase()}
              </Text>
            </View>
          }
        />
        <View style={styles.rankPos}>
          <RankBadge rank={contestant.rank} size="sm" />
        </View>
        <View style={styles.movementPos}>
          <RankMovementBadge movement={contestant.movement} />
        </View>
      </View>

      <View style={styles.body}>
        <View style={styles.nameRow}>
          <Text style={styles.stageName} numberOfLines={1}>
            {contestant.stageName ?? contestant.name}
          </Text>
          {contestant.isVerified && (
            <BadgeCheck size={14} color={Colors.secondary} fill={Colors.secondary} strokeWidth={0} />
          )}
        </View>
        <Text style={styles.realName} numberOfLines={1}>{contestant.name}</Text>

        {(locality || contestant.category) && (
          <View style={styles.infoRow}>
            {locality && (
              <>
                <MapPin size={11} color={Colors.onSurfaceVariant} strokeWidth={2} />
                <Text style={styles.infoText} numberOfLines={1}>{locality}</Text>
              </>
            )}
            {contestant.category && locality && <Text style={styles.dot}>·</Text>}
            {contestant.category && <Text style={styles.infoText}>{contestant.category}</Text>}
          </View>
        )}

        <Text style={styles.votes}>{formatVoteCount(contestant.votes)} votes</Text>

        <VoteButton onPress={onVote} label="Vote" variant="primary" size="sm" loading={isVoting} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: Colors.surfaceContainerLowest,
    borderRadius:    Radius.xl,
    overflow:        'hidden',
    borderWidth:     1,
    borderColor:     Colors.surfaceContainerHigh,
    flex:            1,
  },
  pressed:          { opacity: 0.88 },
  imageWrap:        { position: 'relative', height: 160 },
  image:            { width: '100%', height: '100%' },
  photoPlaceholder: { backgroundColor: Colors.primaryContainer, alignItems: 'center', justifyContent: 'center' },
  placeholderInitial: { ...Typography.headlineMd, color: Colors.onPrimaryContainer },
  rankPos:          { position: 'absolute', top: Spacing.sm, left: Spacing.sm },
  movementPos:      { position: 'absolute', top: Spacing.sm, right: Spacing.sm },
  body:             { padding: Spacing.sm, gap: 3 },
  nameRow:          { flexDirection: 'row', alignItems: 'center', gap: 3 },
  stageName:        { ...Typography.labelMd, color: Colors.onSurface, flex: 1 },
  realName:         { ...Typography.caption, color: Colors.onSurfaceVariant },
  infoRow:          { flexDirection: 'row', alignItems: 'center', gap: 3, marginVertical: 2 },
  infoText:         { ...Typography.caption, color: Colors.onSurfaceVariant },
  dot:              { ...Typography.caption, color: Colors.outlineVariant },
  votes:            { ...Typography.labelSm, color: Colors.primary, fontWeight: '700' as const, marginBottom: 6 },
});
