import React from 'react';
import { View } from 'react-native';

/** The prototype's `Spacer` — a bare vertical gap between design blocks. */
export function Spacer({ h = 16 }: { h?: number }) {
  return <View style={{ height: h }} />;
}
