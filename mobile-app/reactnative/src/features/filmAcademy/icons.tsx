// Design glyphs. The prototype draws with Ionicons; this app's set is
// lucide-react-native, so each design role maps to the lucide mark whose
// silhouette reads the same at 21px. Screens import `Glyph` (or a single icon
// directly) instead of reaching for Ionicons.
import Bell from 'lucide-react-native/icons/bell';
import BookOpen from 'lucide-react-native/icons/book-open';
import CalendarDays from 'lucide-react-native/icons/calendar-days';
import Check from 'lucide-react-native/icons/check';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import CircleCheck from 'lucide-react-native/icons/circle-check';
import CircleDot from 'lucide-react-native/icons/circle-dot';
import Circle from 'lucide-react-native/icons/circle';
import CircleX from 'lucide-react-native/icons/circle-x';
import ClipboardList from 'lucide-react-native/icons/clipboard-list';
import Clock from 'lucide-react-native/icons/clock';
import Download from 'lucide-react-native/icons/download';
import FileText from 'lucide-react-native/icons/file-text';
import Film from 'lucide-react-native/icons/film';
import GraduationCap from 'lucide-react-native/icons/graduation-cap';
import ArrowRight from 'lucide-react-native/icons/arrow-right';
import Lock from 'lucide-react-native/icons/lock';
import Play from 'lucide-react-native/icons/play';
import Search from 'lucide-react-native/icons/search';
import Sparkles from 'lucide-react-native/icons/sparkles';
import TriangleAlert from 'lucide-react-native/icons/triangle-alert';
import User from 'lucide-react-native/icons/user';
import Wallet from 'lucide-react-native/icons/wallet';
import React from 'react';
import { T } from './studio';

export const GLYPHS = {
  back: ChevronLeft,
  next: ChevronRight,
  arrow: ArrowRight,
  bell: Bell,
  search: Search,
  film: Film,
  clock: Clock,
  calendar: CalendarDays,
  lessons: BookOpen,
  assignments: ClipboardList,
  resources: FileText,
  receipts: Wallet,
  tuition: Wallet,
  activity: Sparkles,
  profile: User,
  certificate: GraduationCap,
  locked: Lock,
  play: Play,
  done: CircleCheck,
  check: Check,
  failed: CircleX,
  warn: TriangleAlert,
  // The prototype's single-select rows draw Ionicons radio-button-on/off in the
  // brand violet; these are the lucide equivalents at the same weight.
  radio: CircleDot,
  radioOff: Circle,
  upload: Download,
} as const;

export type GlyphName = keyof typeof GLYPHS;

/** Ionicons-equivalent at the prototype's default size (21, colour `T.purple`). */
export function Glyph({ name, size = 21, color = T.purple }: {
  name: GlyphName; size?: number; color?: string;
}) {
  const Icon = GLYPHS[name];
  return <Icon size={size} color={color} strokeWidth={2.1} />;
}
