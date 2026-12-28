// The entry point every module screen uses, so "Call driver" / "Call rider" /
// "Call about this order" are worded in one place and every route pushed is one the
// call screen can actually validate. A missing id renders nothing rather than a
// button that would 404.

import React from 'react';
import type { ViewStyle } from 'react-native';
import { router } from 'expo-router';

import PrimaryButton from '@/components/PrimaryButton';

import { callActionLabel, type CallKind, type CallMode } from './endpoints';
import { callHref } from './navigate';

export interface CallButtonProps {
  kind: CallKind;
  id: string | undefined | null;
  mode?: CallMode;
  /** Names the other person on the room screen. */
  peerName?: string;
  label?: string;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  style?: ViewStyle;
}

export default function CallButton({
  kind,
  id,
  mode = 'voice',
  peerName,
  label,
  variant = 'secondary',
  style,
}: CallButtonProps) {
  if (!id) return null;
  return (
    <PrimaryButton
      label={label ?? callActionLabel(kind)}
      variant={variant}
      style={style}
      onPress={() => router.push(callHref(kind, id, mode, peerName))}
    />
  );
}
