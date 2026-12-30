import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { KitColor, KitShape, KitType } from '@/constants/welcomeKit';
import type { LegalBlock, LegalDoc, LegalSection } from '@/legal/types';

/**
 * Renders a bundled legal document (src/legal/*) in the kit's typography — the `.doc` the concept
 * puts inside `.body` (`documentSheet()` from app.js:183-187, styles.css:204-207).
 *
 * Not a WebView, not markdown-it: the documents are structured data, the kit's numbers are already
 * tokenised in src/constants/welcomeKit.ts, and a WebView would drop a browser-shaped hole into the
 * middle of a sheet that is otherwise the app. It is also the reason the legal copy can keep its
 * inline `**emphasis**` markers — the reader sees the accent, and a reviewer of src/legal/terms.ts
 * sees the sentence rather than a tree of one-word objects.
 *
 * What the concept sets, and where each number comes from:
 *  • paragraphs are `--sub` at `p{line-height:1.5;letter-spacing:-.16px}` (16px from the host font),
 *    with `.body p{margin:8px 0 18px}`;
 *  • section heads are `h2{font-size:1.38rem}` with `line-height:1.12;letter-spacing:-1.25px`, in
 *    `--ink`, and have no margins at all — which is why the gap under a heading is the paragraph's
 *    own 8px rather than a spacing rule on the heading;
 *  • `h3` is the heading the stylesheet never restyles, so it keeps the browser's 1.17em (19px);
 *  • `.doc b{color:var(--brand)}` — emphasis in these documents is purple as well as bold, because
 *    the concept's only accent device is colour (`em{font-style:normal;color:var(--brand)}`).
 *
 * The document's own title is not drawn here: the sheet's top bar (`app/legal/[doc].tsx`) renders it
 * as the dialog's `<h2>`, exactly as `pop()` does, so showing it again in the body would read as two
 * headings.
 *
 * The renderer is deliberately dumb. It has no state, no navigation and no accept button; whether a
 * tick was required and where "back" goes belong to the route.
 */

interface Props {
  doc: LegalDoc;
}

/** `**bold**` markers -> styled runs. Odd indices are the emphasized ones. */
function runs(text: string, base: object) {
  return text.split('**').map((part, i) => (
    <Text key={i} style={i % 2 === 1 ? [base, styles.em] : base}>
      {part}
    </Text>
  ));
}

/**
 * The gap above a block, from the block before it — CSS collapses 18 against 8, React Native does
 * not, so the rule is written as the pair it resolves to rather than as two margins.
 */
const gapAbove = (prev: LegalBlock | LegalSection['heading'] | undefined) =>
  prev === undefined || typeof prev === 'string' || prev.kind === 'h3' ? KitShape.docParaGap : KitShape.docBlockGap;

// `prev` widens past LegalBlock because the first block of a section is measured against the heading
// above it, and a heading is a plain string in LegalSection.
function Block({ block, prev }: { block: LegalBlock; prev: LegalBlock | LegalSection['heading'] | undefined }) {
  const gap = gapAbove(prev);

  if (block.kind === 'h3') {
    return <Text style={[styles.h3, { marginTop: gap }]}>{runs(block.text, styles.h3)}</Text>;
  }
  if (block.kind === 'list') {
    return (
      <View style={[styles.list, { marginTop: gap }]}>
        {block.items.map((item, i) => (
          <View key={i} style={styles.listRow}>
            {/* The concept has no list element, so the marker takes the accent the document already
                uses for emphasis rather than inventing a third grey. */}
            <View style={styles.bullet} />
            <Text style={styles.li}>{runs(item, styles.li)}</Text>
          </View>
        ))}
      </View>
    );
  }
  return <Text style={[styles.p, { marginTop: gap }]}>{runs(block.text, styles.p)}</Text>;
}

function Section({ section, first }: { section: LegalSection; first: boolean }) {
  return (
    <View>
      <Text style={[styles.h2, { marginTop: first ? KitShape.docParaGap : KitShape.docBlockGap }]}>
        {runs(section.heading, styles.h2)}
      </Text>
      {section.blocks.map((block, i) => (
        <Block key={i} block={block} prev={i === 0 ? section.heading : section.blocks[i - 1]} />
      ))}
    </View>
  );
}

export default function LegalDocument({ doc }: Props) {
  return (
    <View style={styles.doc}>
      {/* `.doc b` — the line that says what the document is, in the concept's accent. */}
      <Text style={styles.eyebrow}>{doc.eyebrow}</Text>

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

      {doc.sections.map((section, i) => (
        <Section key={section.heading} section={section} first={i === 0} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  doc: { width: '100%' },
  // `.doc b{color:var(--brand)}` on the 700 weight `b,strong` gets from styles.css:4.
  eyebrow: { ...KitType.body, color: KitColor.brand },
  /**
   * The facts a reader checks first. The concept has no metadata table, so it is drawn with the
   * tinted-row geometry it does have — `.account,.sample{margin:14px 0;background:var(--soft);
   * border-radius:14px;padding:5px 12px}` — with the padding opened up for six rows and `small
   * {font-size:.81rem;color:var(--sub)}` for the type.
   */
  meta: {
    backgroundColor: KitColor.soft,
    borderRadius: KitShape.docMetaRadius,
    paddingVertical: KitShape.docMetaPadV,
    paddingHorizontal: KitShape.docMetaPadH,
    marginTop: KitShape.docMetaGap,
    marginBottom: KitShape.docMetaGap,
    gap: 6,
  },
  metaRow: { flexDirection: 'row' },
  // Fixed label column: the facts are scanned top-to-bottom, and a ragged left edge turns
  // a table into a paragraph.
  metaLabel: { ...KitType.utility, color: KitColor.sub, width: KitShape.docMetaLabelWidth },
  metaValue: { ...KitType.utility, color: KitColor.ink, flex: 1 },
  // `h1,h2{line-height:1.12;letter-spacing:-1.25px}`, `h2{font-size:1.38rem}`, colour from
  // `#phone{color:var(--ink)}`.
  h2: { ...KitType.docH2, color: KitColor.ink },
  h3: { ...KitType.docH3, color: KitColor.ink },
  // `p{line-height:1.5;color:var(--sub)}` — document prose is secondary colour, never ink.
  p: { ...KitType.body, color: KitColor.sub },
  list: { gap: 6 },
  listRow: { flexDirection: 'row' },
  bullet: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: KitColor.brand,
    // Aligned to the first line's centre (24px leading) rather than the row's top.
    marginTop: 10,
    marginRight: 12,
  },
  li: { ...KitType.body, color: KitColor.sub, flex: 1 },
  // `.doc b` — emphasis in a legal document is the accent colour as well as the weight.
  em: { fontWeight: '700' as const, color: KitColor.brand },
});
