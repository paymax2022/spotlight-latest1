import Minus from 'lucide-react-native/icons/minus';
import TrendingDown from 'lucide-react-native/icons/trending-down';
import TrendingUp from 'lucide-react-native/icons/trending-up';
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Typography } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { VotingColors } from '../constants/voting.constants';
import { Colors } from '@/constants/tokens';
import { resolveMovement } from '../utils/voteFormatters';
import type { RankChange } from '../types/voting.types';

interface Props {
  movement?: 'UP' | 'DOWN' | 'SAME';
  /** Raw lowercase trend signal from the endpoint; preferred over `movement`. */
  rankChange?: RankChange;
  previousRank?: number;
  currentRank?: number;
}

export default function RankMovementBadge({ movement, rankChange, previousRank, currentRank }: Props) {
  // Prefer the endpoint's rankChange signal; fall back to legacy movement, then 'SAME'.
  const resolved = resolveMovement(rankChange, movement);
  const diff = previousRank && currentRank ? Math.abs(previousRank - currentRank) : undefined;

  if (resolved === 'UP') {
    return (
      <View style={[styles.badge, styles.up]}>
        <TrendingUp size={11} color={VotingColors.contestLive} strokeWidth={2.5} />
        {diff ? <Text style={[styles.text, { color: VotingColors.contestLive }]}>+{diff}</Text> : null}
      </View>
    );
  }

  if (resolved === 'DOWN') {
    return (
      <View style={[styles.badge, styles.down]}>
        <TrendingDown size={11} color={Colors.error} strokeWidth={2.5} />
        {diff ? <Text style={[styles.text, { color: Colors.error }]}>-{diff}</Text> : null}
      </View>
    );
  }

  return (
    <View style={[styles.badge, styles.same]}>
      <Minus size={11} color={Colors.onSurfaceVariant} strokeWidth={2.5} />
    </View>
  );
}

const styles = StyleSheet.create({
  badge:  { flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 6, paddingVertical: 3, borderRadius: Radius.full },
  up:     { backgroundColor: VotingColors.contestLiveBg },
  down:   { backgroundColor: Colors.errorContainer },
  same:   { backgroundColor: Colors.surfaceContainerHigh },
  text:   { ...Typography.caption, fontWeight: '700' as const },
});
