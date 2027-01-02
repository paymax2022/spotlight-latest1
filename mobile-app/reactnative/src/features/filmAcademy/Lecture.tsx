// A deliberately small markdown renderer covering exactly what the curriculum
// paragraphs. Adding a markdown dependency for this subset would be a large
// amount of surface area — and shipping the lecture as raw asterisks would be
// worse than either.

import React, { useMemo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { T, base, GAP } from './studio';

/** Splits a line into runs, marking the **bold** ones. */
function inline(text: string): Array<{ text: string; bold: boolean }> {
  const parts: Array<{ text: string; bold: boolean }> = [];
  const re = /\*\*(.+?)\*\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push({ text: text.slice(last, m.index), bold: false });
    parts.push({ text: m[1], bold: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), bold: false });
  return parts.length ? parts : [{ text, bold: false }];
}

function Rich({ text, style }: { text: string; style?: object }) {
  return (
    <Text style={style}>
      {inline(text).map((p, i) => (
        <Text key={i} style={p.bold ? styles.bold : undefined}>{p.text}</Text>
      ))}
    </Text>
  );
}

type Block =
  | { kind: 'h1' | 'h2' | 'h3' | 'p' | 'quote'; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'table'; rows: string[][] };

function parse(md: string): Block[] {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let para: string[] = [];

  const flush = () => {
    if (para.length) {
      blocks.push({ kind: 'p', text: para.join(' ').trim() });
      para = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();

    if (!t) { flush(); continue; }

    if (t.startsWith('### ')) { flush(); blocks.push({ kind: 'h3', text: t.slice(4) }); continue; }
    if (t.startsWith('## '))  { flush(); blocks.push({ kind: 'h2', text: t.slice(3) }); continue; }
    if (t.startsWith('# '))   { flush(); blocks.push({ kind: 'h1', text: t.slice(2) }); continue; }
    if (t.startsWith('> '))   { flush(); blocks.push({ kind: 'quote', text: t.slice(2) }); continue; }

    // (---) carries no content and is dropped.
    if (t.startsWith('|') && t.endsWith('|')) {
      flush();
      const rows: string[][] = [];
      while (i < lines.length) {
        const r = lines[i].trim();
        if (!r.startsWith('|') || !r.endsWith('|')) break;
        const cells = r.slice(1, -1).split('|').map((c) => c.trim());
        if (!cells.every((c) => /^-{2,}$/.test(c))) rows.push(cells);
        i++;
      }
      i--;
      if (rows.length) blocks.push({ kind: 'table', rows });
      continue;
    }

    if (/^[-*] /.test(t)) {
      flush();
      const items: string[] = [];
      while (i < lines.length && /^[-*] /.test(lines[i].trim())) {
        items.push(lines[i].trim().slice(2));
        i++;
      }
      i--;
      blocks.push({ kind: 'ul', items });
      continue;
    }

    if (/^\d+\. /.test(t)) {
      flush();
      const items: string[] = [];
      while (i < lines.length && /^\d+\. /.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s*/, ''));
        i++;
      }
      i--;
      blocks.push({ kind: 'ol', items });
      continue;
    }

    para.push(t);
  }
  flush();
  return blocks;
}

export function Lecture({ markdown }: { markdown: string }) {
  const blocks = useMemo(() => parse(markdown), [markdown]);

  return (
    <View>
      {blocks.map((b, i) => {
        switch (b.kind) {
          case 'h1': return <Rich key={i} text={b.text} style={styles.h1} />;
          case 'h2': return <Rich key={i} text={b.text} style={styles.h2} />;
          case 'h3': return <Rich key={i} text={b.text} style={styles.h3} />;
          case 'quote':
            return (
              <View key={i} style={styles.quote}>
                <Rich text={b.text} style={styles.quoteText} />
              </View>
            );
          case 'ul':
            return (
              <View key={i} style={styles.list}>
                {b.items.map((it, j) => (
                  <View key={j} style={styles.li}>
                    <Text style={styles.bullet}>•</Text>
                    <Rich text={it} style={styles.liText} />
                  </View>
                ))}
              </View>
            );
          case 'ol':
            return (
              <View key={i} style={styles.list}>
                {b.items.map((it, j) => (
                  <View key={j} style={styles.li}>
                    <Text style={styles.bullet}>{j + 1}.</Text>
                    <Rich text={it} style={styles.liText} />
                  </View>
                ))}
              </View>
            );
          case 'table':
            return (
              <View key={i} style={styles.table}>
                {b.rows.map((row, r) => (
                  <View key={r} style={[styles.tr, r === 0 && styles.trHead]}>
                    {row.map((cell, c) => (
                      <Rich key={c} text={cell} style={[styles.td, r === 0 && styles.th] as never} />
                    ))}
                  </View>
                ))}
              </View>
            );
          default:
            return <Rich key={i} text={b.text} style={styles.p} />;
        }
      })}
    </View>
  );
}

// Signature Studio only: the lesson body is the most-read surface in the academy,
// so its prose, markers and metrics come from `studio.ts`, not from the app-wide
// scales.
//
// RHYTHM: `base.para` is the design's prose — 14/22 in `T.body` with `marginVertical:
// 14` (`para`, App.js:74) — and it is the ONLY margin in the article. The prototype
// stacks `s.section` and `s.para` as bare siblings inside `s.body` with no spacers at
// all, so this renderer adds no container gap and no heading margins either: a gap on
// top of the paragraph margins would silently widen every prose break to 36px where
// the design draws 28 (and 14 between a heading and its paragraph, which the design
// also draws as 14). Where a run sits inside a row — a list item, a table cell — the
// margin is zeroed, because there the rhythm belongs to the row.
//
// LADDER: measured against the content this renders. The five curriculum tiers hold
// 148 `##` lines and ZERO `#` or `###` across 78 lesson bodies (each of which opens
// with a `##`), and the seeded A04 lecture is the only text in the corpus with a `#`.
// So `##` IS the design's article-heading voice — `s.section`, 18/800, the one the
// prototype itself uses for a heading inside a card or lesson body (App.js:71/74/77) —
// and `#` maps to the same voice rather than to a larger one the design never draws.
// `base.title` (27/800) stays the page's voice: the lesson name the screen renders
// above the still. `###` steps down to `s.label` (14/700 ink), the design's only other
// in-body type voice, and takes no colour override of its own — every heading in
// App.js is `T.ink`.
const styles = StyleSheet.create({
  h1:    base.section,
  h2:    base.section,
  h3:    base.label,
  p:     base.para,
  bold:  { color: T.ink, fontWeight: '700' },
  list:  { gap: 4, paddingLeft: 4 },
  li:    { flexDirection: 'row', gap: GAP.sm, alignItems: 'flex-start' },
  // The design never renders a markdown list as markup — it writes its bullets
  // INSIDE `s.para` ("• Clear visual intention\n• …", App.js:74) — so a marker here
  // inherits the prose colour, which is what the prototype's literal bullet does.
  bullet:{ ...base.para, marginVertical: 0, color: T.body, minWidth: 16 },
  liText:{ ...base.para, marginVertical: 0, flex: 1 },
  // Also no precedent: App.js contains no `borderLeft*` rule and never renders a
  // blockquote, so the bar is this kit's own device for the one thing a lecture
  // needs and the mock-up never drew. It takes the design's softest violet tint
  // rather than `T.primary`, because nothing in the prototype paints prose chrome in
  // brand violet — the violet is reserved for interactive and accent marks.
  quote: { borderLeftWidth: 3, borderLeftColor: T.lavender, paddingLeft: GAP.sm,
           paddingVertical: 4 },
  quoteText: { ...base.para, marginVertical: 0, fontStyle: 'italic' },
  // A ruled, clipped stack of bordered rows is exactly what `base.moduleList`
  // already describes, so the table borrows its border and radius (14) rather
  // than the old 4px well.
  table: { ...base.moduleList },
  tr:    { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: T.border },
  trHead:{ backgroundColor: T.lavender },
  td:    { ...base.para, marginVertical: 0, flex: 1, padding: GAP.sm },
  th:    base.label,
});
