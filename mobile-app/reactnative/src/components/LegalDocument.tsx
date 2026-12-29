import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Colors, Radius, Spacing, Typography } from '@/constants/tokens';
import type { LegalBlock, LegalDoc, LegalSection } from '@/legal/types';

/**
 * Renders a bundled legal document (src/legal/*) in the app's own type system.
 *
 * Not a WebView, not markdown-it: the documents are structured data, the app already owns
 * the type scale they should be set in, and a WebView would drop a full-width chrome frame
 * into the middle of a sheet that is otherwise the app. It is also the reason the legal
 * copy can keep its inline `**emphasis**` markers — the reader sees bold, and a reviewer
 * of src/legal/terms.ts sees the sentence rather than a tree of one-word objects.
 *
 * The renderer is deliberately dumb. It has no state, no navigation and no accept button;
 * whether a tick was required and where "back" goes belong to the route.
 */

interface Props {
  doc: LegalDoc;
}

/** `**bold**` markers -> styled runs. Odd indices are the emphasized ones. */
function runs(text: string, base: object) {
  return text.split('**').map((part, i) => (
    <Text key={i} style={i % 2 === 1 ? [base, styles.bold] : base}>
      {part}
    </Text>
  ));
}

function Block({ block }: { block: LegalBlock }) {
  if (block.kind === 'h3') {
    return <Text style={styles.h3}>{runs(block.text, styles.h3)}</Text>;
  }
  if (block.kind === 'list') {
    return (
      <View style={styles.list}>
        {block.items.map((item, i) => (
          <View key={i} style={styles.listRow}>
            <View style={styles.bullet} />
            <Text style={styles.li}>{runs(item, styles.li)}</Text>
          </View>
        ))}
      </View>
    );
  }
  return <Text style={styles.p}>{runs(block.text, styles.p)}</Text>;
}

function Section({ section }: { section: LegalSection }) {
  return (
    <View style={styles.section}>
      <Text style={styles.h2}>{runs(section.heading, styles.h2)}</Text>
      {section.blocks.map((block, i) => (
        <Block key={i} block={block} />
      ))}
    </View>
  );
}

export default function LegalDocument({ doc }: Props) {
  return (
    <View>
      <Text style={styles.eyebrow}>{doc.eyebrow}</Text>
      <Text style={styles.title}>{doc.title}</Text>

      {doc.meta.length > 0 && (
        <View style={styles.meta}>
          {doc.meta.map((m) => (
            <View key={m.label} style={styles.metaRow}>
              <Text style={styles.metaLabel}>{m.label}</Text>
              <Text style={styles.metaValue}>{runs(m.value, styles.metaValue)}</Text>
            </View>
          ))}
        </View>
      )}

      {doc.sections.map((section) => (
        <Section key={section.heading} section={section} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  eyebrow: {
    ...Typography.labelSm,
    color: Colors.primary,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    marginBottom: Spacing.xs,
  },
  title: { ...Typography.headlineLgMobile, color: Colors.onSurface, marginBottom: Spacing.md },
  meta: {
    backgroundColor: Colors.surfaceContainerLow,
    borderRadius: Radius.lg,
    padding: Spacing.md,
    gap: Spacing.xs,
    marginBottom: Spacing.lg,
  },
  metaRow: { flexDirection: 'row', gap: Spacing.sm },
  // Fixed label column: the facts are scanned top-to-bottom, and a ragged left edge turns
  // a table into a paragraph.
  metaLabel: { ...Typography.labelSm, color: Colors.onSurfaceVariant, width: 116 },
  metaValue: { ...Typography.labelSm, color: Colors.onSurface, flex: 1 },
  section: { marginBottom: Spacing.lg },
  h2: { ...Typography.titleLg, color: Colors.onSurface, marginBottom: Spacing.sm },
  h3: { ...Typography.labelLg, color: Colors.onSurface, marginTop: Spacing.xs, marginBottom: Spacing.xs },
  p: { ...Typography.bodySm, color: Colors.onSurface, marginBottom: Spacing.sm, lineHeight: 22 },
  list: { marginBottom: Spacing.sm, gap: Spacing.xs },
  listRow: { flexDirection: 'row', gap: Spacing.sm },
  bullet: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: Colors.outline,
    // Aligned to the first line's centre rather than the row's top.
    marginTop: 8,
  },
  li: { ...Typography.bodySm, color: Colors.onSurface, flex: 1, lineHeight: 22 },
  bold: { fontWeight: '700' },
});
