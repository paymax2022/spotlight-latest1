import { iconByName } from '@/lib/icons/byName';
import type { LucideIcon } from 'lucide-react-native';
import CloudOff from 'lucide-react-native/icons/cloud-off';
import Inbox from 'lucide-react-native/icons/inbox';
import React from 'react';
import { View, Text, StyleSheet, ActivityIndicator, Pressable } from 'react-native';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import PrimaryButton from '@/components/PrimaryButton';

type Kind = 'loading' | 'empty' | 'error';

interface Props {
  kind: Kind;
  title?: string;
  message?: string;
  icon?: string;                 // lucide name (empty/error)
  actionLabel?: string;
  onAction?: () => void;
  // Optional second action, rendered under the primary one as a quieter link.
  // Empty states are often the ONLY place a feature is discoverable — a merchant
  // with no orders is exactly who needs to hear they can promote themselves —
  // and that offer must not compete with the primary next step.
  secondaryActionLabel?: string;
  onSecondaryAction?: () => void;
  compact?: boolean;             // render inline (no flex:1 centering)
  hideIcon?: boolean;            // omit the leading icon (empty/error only)
}

/**
 * Shared loading / empty / error state block, reusable across modules so each
 * screen renders states consistently instead of re-styling them inline.
 */
export default function StateView({ kind, title, message, icon, actionLabel, onAction, secondaryActionLabel, onSecondaryAction, compact, hideIcon }: Props) {
  const IconComponent =
    iconByName(icon ?? '') ??
    (kind === 'error' ? CloudOff : Inbox);

  return (
    <View style={[styles.wrap, compact && styles.compact]}>
      {kind === 'loading' ? (
        <>
          <ActivityIndicator size="large" color={Colors.primary} />
          {message ? <Text style={styles.message}>{message}</Text> : null}
        </>
      ) : (
        <>
          {hideIcon ? null : (
            <View style={[styles.iconBox, kind === 'error' && styles.iconBoxError]}>
              <IconComponent
                size={30}
                color={kind === 'error' ? Colors.error : Colors.onSurfaceVariant}
                strokeWidth={1.8}
              />
            </View>
          )}
          {title ? <Text style={styles.title}>{title}</Text> : null}
          {message ? <Text style={styles.message}>{message}</Text> : null}
          {actionLabel && onAction ? (
            <View style={styles.actionWrap}>
              <PrimaryButton label={actionLabel} onPress={onAction} fullWidth={false} />
            </View>
          ) : null}
          {/*
            The quieter link the prop comment above promises. `0edc8e05b` added the props, the
            destructure and the two style keys, and no JSX — so for the life of this component every
            caller has been passing an action into a void. Both callers exist and both are the
            recoverable kind: a restaurant owner's "Feature my restaurant", and on the shared-ride
            side the "Try again" that is a commuter's only way back from an invitation that failed
            to resolve (`app/mobility/ride-share/invite/[token].tsx:117-118`). Rendered on its own
            guard, not nested under the primary, because a secondary without a primary is still an
            action somebody declared.
          */}
          {secondaryActionLabel && onSecondaryAction ? (
            <Pressable
              onPress={onSecondaryAction}
              accessibilityRole="button"
              hitSlop={8}
              style={styles.secondaryAction}
            >
              <Text style={styles.secondaryActionLabel}>{secondaryActionLabel}</Text>
            </Pressable>
          ) : null}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  secondaryAction: { paddingVertical: Spacing.xs, paddingHorizontal: Spacing.sm },
  secondaryActionLabel: {
    ...Typography.bodySm,
    color: Colors.primary,
    fontWeight: '600',
    textAlign: 'center',
  },
  wrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.xl,
    gap: Spacing.md,
  },
  compact: { flex: 0, paddingVertical: Spacing.xxl },
  iconBox: {
    width: 64,
    height: 64,
    borderRadius: Radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.surfaceContainer,
  },
  iconBoxError: { backgroundColor: Colors.errorContainer },
  title: { ...Typography.titleMd, color: Colors.onSurface, textAlign: 'center' },
  message: { ...Typography.bodyMd, color: Colors.onSurfaceVariant, textAlign: 'center' },
  actionWrap: { marginTop: Spacing.xs },
});
