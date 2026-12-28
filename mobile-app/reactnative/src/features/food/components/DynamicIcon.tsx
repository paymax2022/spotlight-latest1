import { iconByName } from '@/lib/icons/byName';
import type { LucideIcon } from 'lucide-react-native';
import Utensils from 'lucide-react-native/icons/utensils';
import React from 'react';

/** Render a lucide icon by name, falling back to a sensible default. */
export default function DynamicIcon({
  name,
  size = 22,
  color,
  strokeWidth = 1.8,
}: {
  name?: string;
  size?: number;
  color: string;
  strokeWidth?: number;
}) {
  const IC = iconByName(name ?? '') ?? Utensils;
  return <IC size={size} color={color} strokeWidth={strokeWidth} />;
}
