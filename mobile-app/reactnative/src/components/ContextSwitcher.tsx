import BadgeCheck from 'lucide-react-native/icons/badge-check';
import Briefcase from 'lucide-react-native/icons/briefcase';
import Building2 from 'lucide-react-native/icons/building-complex';
import Check from 'lucide-react-native/icons/check';
import ChevronDown from 'lucide-react-native/icons/chevron-down';
import ShieldCheck from 'lucide-react-native/icons/shield-check';
import Store from 'lucide-react-native/icons/store';
import X from 'lucide-react-native/icons/x';
import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet, Modal, ScrollView } from 'react-native';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import { useContext as usePropertyContext, useSwitchContext } from '@/features/property/hooks';
import type { ContextEntityType, ContextRole, PropertyContext } from '@/features/property/types';

const TYPE_ICON: Record<ContextEntityType, React.ComponentType<{ size?: number; color?: string; strokeWidth?: number }>> = {
  estate:   ShieldCheck,
  property: Building2,
  agency:   Briefcase,
  org:      Store,
  role:     BadgeCheck,
};

const TYPE_LABEL: Record<ContextEntityType, string> = {
  estate:   'Estate',
  property: 'Property',
  agency:   'Agency',
  org:      'Organisation',
  role:     'Professional role',
};

// Human labels for role slugs; anything unlisted shows its slug.
const ROLE_LABEL: Partial<Record<ContextRole, string>> = {
  estate_manager: 'Estate Manager',
  developer:      'Property Developer',
  agent:          'Agent',
  estate_admin:   'Estate Admin',
};

const roleLabel = (r: ContextRole): string => ROLE_LABEL[r] ?? r;

/**
 * Reusable active-context picker shown in the Property hub top bar. Lets a user
 * switch which estate / property / agency / org scopes their Property experience.
 * Backed by /api/finance/property/context(+/switch) (mock-flagged).
 */
export default function ContextSwitcher() {
  const [open, setOpen] = useState(false);
  const { data, isLoading } = usePropertyContext();
  const switchCtx = useSwitchContext();

  const contexts = data?.contexts ?? [];
  const active = data?.activeContext
    ? contexts.find((c) => c.type === data.activeContext!.type && c.id === data.activeContext!.id)
    : undefined;

  const ActiveIcon = active ? TYPE_ICON[active.type] : Building2;

  const onSelect = (c: PropertyContext) => {
    if (switchCtx.isPending) return;
    // Role entities are informational; the server refuses to switch into them.
    if (c.type === 'role') return;
    switchCtx.mutate({ contextType: c.type, contextId: c.id });
    setOpen(false);
  };

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel="Switch active context"
        disabled={isLoading || contexts.length === 0}
        style={({ pressed }) => [styles.pill, pressed && styles.pressed]}
      >
        <ActiveIcon size={16} color={Colors.primary} strokeWidth={2} />
        <Text style={styles.pillText} numberOfLines={1}>
          {active?.name ?? (isLoading ? 'Loading…' : 'No context')}
        </Text>
        <ChevronDown size={16} color={Colors.onSurfaceVariant} strokeWidth={2} />
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)}>
          <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>Switch context</Text>
              <Pressable onPress={() => setOpen(false)} hitSlop={10} accessibilityLabel="Close">
                <X size={20} color={Colors.onSurfaceVariant} strokeWidth={2} />
              </Pressable>
            </View>
            <Text style={styles.sheetSub}>Choose the estate, property, agency or org to act within.</Text>

            <ScrollView style={styles.list} showsVerticalScrollIndicator={false}>
              {contexts.map((c) => {
                const Icon = TYPE_ICON[c.type];
                const isRole = c.type === 'role';
                const isActive = !isRole && active?.type === c.type && active?.id === c.id;
                return (
                  <Pressable
                    key={`${c.type}:${c.id}`}
                    onPress={() => onSelect(c)}
                    disabled={isRole}
                    accessibilityRole={isRole ? 'text' : 'button'}
                    accessibilityState={{ disabled: isRole }}
                    style={({ pressed }) => [styles.row, isActive && styles.rowActive, isRole && styles.rowInfo, pressed && !isRole && styles.pressed]}
                  >
                    <View style={styles.rowIcon}>
                      <Icon size={18} color={Colors.primary} strokeWidth={2} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.rowName} numberOfLines={1}>{c.name}</Text>
                      <Text style={styles.rowMeta} numberOfLines={1}>
                        {TYPE_LABEL[c.type]} · {c.roles.map(roleLabel).join(', ')}
                      </Text>
                    </View>
                    {isActive ? <Check size={18} color={Colors.teal} strokeWidth={2.5} /> : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    maxWidth: 200,
    paddingVertical: 6,
    paddingHorizontal: Spacing.sm,
    borderRadius: Radius.full,
    backgroundColor: Colors.surfaceContainerLowest,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
  },
  pillText: { ...Typography.labelMd, color: Colors.onSurface, flexShrink: 1 },
  pressed: { opacity: 0.7 },
  backdrop: { flex: 1, backgroundColor: 'rgba(11,28,48,0.45)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: Colors.background,
    borderTopLeftRadius: Radius.xl,
    borderTopRightRadius: Radius.xl,
    paddingHorizontal: Spacing.containerMargin,
    paddingTop: Spacing.lg,
    paddingBottom: Spacing.xl,
    maxHeight: '70%',
    ...shadow1,
  },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sheetTitle: { ...Typography.titleLg, color: Colors.onSurface },
  sheetSub: { ...Typography.bodySm, color: Colors.onSurfaceVariant, marginTop: Spacing.xs, marginBottom: Spacing.md },
  list: { flexGrow: 0 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    paddingVertical: Spacing.md,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceContainerLowest,
    borderWidth: 1,
    borderColor: Colors.surfaceContainerLow,
    marginBottom: Spacing.sm,
  },
  rowActive: { borderColor: Colors.teal },
  rowInfo: { backgroundColor: Colors.surfaceContainerLow },
  rowIcon: { width: 40, height: 40, borderRadius: Radius.md, backgroundColor: Colors.iconBgPurple, alignItems: 'center', justifyContent: 'center' },
  rowName: { ...Typography.labelLg, color: Colors.onSurface },
  rowMeta: { ...Typography.labelSm, color: Colors.onSurfaceVariant, textTransform: 'capitalize' },
});
