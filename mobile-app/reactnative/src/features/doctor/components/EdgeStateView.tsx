import AlertCircle from 'lucide-react-native/icons/circle-exclamation-point';
import AlertTriangle from 'lucide-react-native/icons/triangle-exclamation-point';
import ArrowUpCircle from 'lucide-react-native/icons/circle-arrow-up';
import Award from 'lucide-react-native/icons/award';
import CalendarDays from 'lucide-react-native/icons/calendar-days';
import Clock from 'lucide-react-native/icons/clock';
import CloudOff from 'lucide-react-native/icons/cloud-off';
import FileLock from 'lucide-react-native/icons/file-lock';
import FileText from 'lucide-react-native/icons/file-text';
import FlaskConical from 'lucide-react-native/icons/flask-conical';
import Hourglass from 'lucide-react-native/icons/hourglass';
import Info from 'lucide-react-native/icons/info';
import Lock from 'lucide-react-native/icons/lock';
import MessageSquare from 'lucide-react-native/icons/message-square';
import MicOff from 'lucide-react-native/icons/mic-off';
import RefreshCw from 'lucide-react-native/icons/refresh-cw';
import ShieldAlert from 'lucide-react-native/icons/shield-exclamation-point';
import SignalLow from 'lucide-react-native/icons/signal-low';
import Star from 'lucide-react-native/icons/star';
import UploadCloud from 'lucide-react-native/icons/cloud-upload';
import User from 'lucide-react-native/icons/user';
import VideoOff from 'lucide-react-native/icons/video-off';
import Wallet from 'lucide-react-native/icons/wallet';
import Wrench from 'lucide-react-native/icons/wrench';
import XCircle from 'lucide-react-native/icons/circle-x';
import React from 'react';
import type { LucideIcon } from 'lucide-react-native';
import StateView from './StateView';
import { getEdgeState } from '@/api/doctor.batch7.api';
import type { EdgeStateKind, EdgeStateDescriptor } from '@/types/doctor.batch7';

// New component: a thin wrapper that resolves an AD edge-state descriptor
// (via the pure getEdgeState helper / EDGE_STATES map) and renders it through
// the shared StateView. Reuse-first — every empty/error edge state in Section AD
// renders here so screens never author bespoke empty/error views. The descriptor
// LucideIcon, so this maps the descriptor icon onto the closest Lucide glyph.
// NEVER a `ref` prop (React-reserved) — none here.

// Ionicons-style descriptor icon name -> Lucide icon component.
const ICON_MAP: Record<string, LucideIcon> = {
  'calendar-outline':            CalendarDays,
  'chatbubble-ellipses-outline': MessageSquare,
  'document-text-outline':       FileText,
  'flask-outline':               FlaskConical,
  'cash-outline':                Wallet,
  'star-outline':                Star,
  'cloud-offline-outline':       CloudOff,
  'alert-circle-outline':        AlertCircle,
  'time-outline':                Clock,
  'videocam-off-outline':        VideoOff,
  'mic-off-outline':             MicOff,
  'cloud-upload-outline':        UploadCloud,
  'person-outline':              User,
  'close-circle-outline':        XCircle,
  'cellular-outline':            SignalLow,
  'sync-outline':                RefreshCw,
  'warning-outline':             AlertTriangle,
  'document-lock-outline':       FileLock,
  'alert-outline':               AlertTriangle,
  'shield-outline':              ShieldAlert,
  'hourglass-outline':           Hourglass,
  'ribbon-outline':              Award,
  'lock-closed-outline':         Lock,
  'construct-outline':           Wrench,
  'arrow-up-circle-outline':     ArrowUpCircle,
};

function resolveIcon(name: string): LucideIcon {
  return ICON_MAP[name] ?? Info;
}

interface Props {
  // Edge-state kind to resolve, OR pass a pre-resolved descriptor.
  kind?:        EdgeStateKind;
  descriptor?:  EdgeStateDescriptor;
  // Wires the descriptor's primary CTA (retry/refresh) to the screen handler.
  onPrimary?:   () => void;
  // Wires the descriptor's secondary CTA.
  onSecondary?: () => void;
}

export default function EdgeStateView({ kind, descriptor, onPrimary, onSecondary }: Props) {
  const d = descriptor ?? (kind ? getEdgeState(kind) : undefined);
  if (!d) return null;

  if (d.variant === 'error') {
    return (
      <StateView
        variant="error"
        title={d.title}
        message={d.message}
        onRetry={onPrimary ?? onSecondary}
      />
    );
  }

  return (
    <StateView
      variant="empty"
      icon={resolveIcon(d.icon)}
      title={d.title}
      message={d.message}
    />
  );
}
