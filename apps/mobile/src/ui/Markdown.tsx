import { marked, type Token, type Tokens } from "marked";
import { createContext, memo, use, type ReactNode } from "react";
import { Linking, ScrollView, StyleSheet, Text, View } from "react-native";
import { color, mono } from "./theme";

const isPage = (href: string) => /^https?:\/\//i.test(href);
/** Others write these addresses, so only links to web pages open. */
export function openLink(href: string) {
  if (isPage(href)) void Linking.openURL(href).catch(() => {});
}
/** How a file that a text links to opens, or nothing when it names none. */
export const FileLinks = createContext<(href: string) => (() => void) | undefined>(() => undefined);

function Link({ href, children }: { href: string; children: ReactNode }) {
  const file = use(FileLinks);
  const open = isPage(href) ? () => openLink(href) : file(href);
  if (!open) return <Text>{children}</Text>;
  return (
    <Text role="link" style={styles.link} onPress={open}>
      {children}
    </Text>
  );
}
const decode = (text: string) =>
  text.replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) =>
    name === "amp" ? "&" : name === "lt" ? "<" : name === "gt" ? ">" : name === "quot" ? '"' : "'",
  );
const inline = (tokens: Token[] | undefined): ReactNode =>
  tokens?.map((token, i) => <Inline key={i} token={token} />);

function Inline({ token }: { token: Token }): ReactNode {
  switch (token.type) {
    case "strong":
      return <Text style={styles.strong}>{inline(token.tokens)}</Text>;
    case "em":
      return <Text style={styles.em}>{inline(token.tokens)}</Text>;
    case "del":
      return <Text style={styles.del}>{inline(token.tokens)}</Text>;
    case "codespan":
      return <Text style={styles.codespan}>{decode((token as Tokens.Codespan).text)}</Text>;
    case "br":
      return "\n";
    case "link": {
      const { href, tokens } = token as Tokens.Link;
      return <Link href={href}>{inline(tokens)}</Link>;
    }
    // Loading it would tell its server who reads this.
    case "image":
      return (
        <Text style={styles.muted}>
          {"[image: " + ((token as Tokens.Image).text || "no name") + "]"}
        </Text>
      );
    default: {
      const { tokens, text, raw } = token as Tokens.Generic;
      return tokens?.length ? inline(tokens) : decode(text ?? raw);
    }
  }
}
function Block({ token }: { token: Token }): ReactNode {
  switch (token.type) {
    case "space":
    case "def":
      return null;
    case "hr":
      return <View style={styles.rule} />;
    case "heading":
      return (
        <Text role="heading" style={[styles.text, styles.heading]} selectable>
          {inline(token.tokens)}
        </Text>
      );
    case "code":
      return <Code>{(token as Tokens.Code).text}</Code>;
    case "blockquote":
      return <View style={styles.quote}>{blocks(token.tokens)}</View>;
    case "list": {
      const { items, ordered, start } = token as Tokens.List;
      return (
        <View style={styles.list}>
          {items.map((item, i) => (
            <View key={i} style={styles.item}>
              <Text style={[styles.text, styles.muted]}>
                {item.task ? (item.checked ? "☑" : "☐") : ordered ? Number(start) + i + "." : "•"}
              </Text>
              <View style={styles.itemBody}>
                {blocks(item.tokens.filter(({ type }) => type !== "checkbox"))}
              </View>
            </View>
          ))}
        </View>
      );
    }
    case "table": {
      const { header, rows } = token as Tokens.Table;
      return (
        <ScrollView horizontal>
          <View style={styles.table}>
            {/* By column, so that every cell of one is as wide as the widest. */}
            {header.map((title, column) => (
              <View key={column} style={styles.column}>
                {[title, ...rows.map((row) => row[column])].map((cell, i) => (
                  <Text
                    key={i}
                    numberOfLines={1}
                    style={[styles.text, styles.cell, !i && styles.strong]}
                  >
                    {inline(cell.tokens)}
                  </Text>
                ))}
              </View>
            ))}
          </View>
        </ScrollView>
      );
    }
    default:
      return (
        <Text style={styles.text} selectable>
          <Inline token={token} />
        </Text>
      );
  }
}
const blocks = (tokens: Token[] | undefined) =>
  tokens?.map((token, i) => <Block key={i} token={token} />);

export const Code = ({ children }: { children: string }) => (
  <ScrollView horizontal style={styles.code} contentContainerStyle={styles.codeBody}>
    <Text style={styles.codeText} selectable>
      {children}
    </Text>
  </ScrollView>
);
/** A reply grows at its end, so the blocks before that are not drawn again. */
const Part = memo(
  ({ token }: { token: Token; targets: string }) => <Block token={token} />,
  (old, now) =>
    old.token.raw === now.token.raw && old.token.type === now.token.type && old.targets === now.targets,
);
export const Markdown = memo(function Markdown({ children }: { children: string }) {
  const tokens = marked.lexer(children);
  // Where `[text][name]` leads can stand after it.
  const targets = JSON.stringify(tokens.links);
  return (
    <View style={styles.all}>
      {tokens.map((token, i) => (
        <Part key={i} token={token} targets={targets} />
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  all: { gap: 10 },
  text: { color: color.fg, fontSize: 16, lineHeight: 24 },
  muted: { color: color.muted },
  strong: { fontWeight: "700" },
  em: { fontStyle: "italic" },
  del: { textDecorationLine: "line-through" },
  link: { color: color.blue },
  heading: { fontSize: 18, fontWeight: "700" },
  codespan: { fontFamily: mono, fontSize: 14, backgroundColor: color.raised },
  code: { backgroundColor: color.raised, borderRadius: 8 },
  codeBody: { padding: 12 },
  codeText: { color: color.fg, fontFamily: mono, fontSize: 13, lineHeight: 19 },
  quote: { borderLeftWidth: 3, borderLeftColor: color.edge, paddingLeft: 12, gap: 10 },
  list: { gap: 6 },
  item: { flexDirection: "row", gap: 8 },
  itemBody: { flex: 1, gap: 6 },
  rule: { height: 1, backgroundColor: color.edge },
  table: { flexDirection: "row" },
  column: { borderColor: color.edge, borderRightWidth: 1 },
  cell: { paddingHorizontal: 10, paddingVertical: 6, borderColor: color.edge, borderBottomWidth: 1 },
});
