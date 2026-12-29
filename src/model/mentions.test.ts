import { describe, expect, it } from "vitest";
import { encodeMention, newPersonId, readMentionAt } from "./mentions";
import { findMentions, findSearchMatch, mentionsToPlainText } from "./mentionText";
import { validatePersonFields } from "./people";
import { parseRichText } from "./richText";
import { stripMentionLinks, toMarkdown, toPlainText } from "./clipboard";

const PERSON = "p_abcdefghijklmnop";

describe("person validation", () => {
  it("requires a name, validates email/phone and bounds fields", () => {
    expect(validatePersonFields({ name: "  Alice  ", email: "a@b.co", phone: "+1 555 0100" })).toMatchObject({
      ok: true,
      fields: { name: "Alice", email: "a@b.co", phone: "+1 555 0100" },
    });
    expect(validatePersonFields({ name: " " }).ok).toBe(false);
    expect(validatePersonFields({ name: "A", email: "not-an-email" }).ok).toBe(false);
    expect(validatePersonFields({ name: "A", phone: "call me" }).ok).toBe(false);
    expect(validatePersonFields({ name: "A", notes: "x".repeat(4001) }).ok).toBe(false);
    expect(validatePersonFields({ name: "Alice", notes: "line one\r\nline two" })).toMatchObject({
      ok: true,
      fields: { notes: "line one\nline two" },
    });
  });
});

describe("mention syntax", () => {
  it("generates immutable opaque ids and escapes names", () => {
    const a = newPersonId();
    const b = newPersonId();
    expect(a).toMatch(/^p_[A-Za-z0-9_-]{16,64}$/);
    expect(a).not.toBe(b);
    const name = "Ada [Lovelace] \\ ops";
    const encoded = encodeMention(PERSON, name);
    expect(encoded).toBe("@[Ada \\[Lovelace\\] \\\\ ops](au-person:p_abcdefghijklmnop)");
    const match = readMentionAt(encoded, 0);
    expect(match).toMatchObject({ personId: PERSON, fallbackName: name, start: 0, end: encoded.length });
  });

  it("parses mentions inside markdown but not code, math, links or emails", () => {
    const token = encodeMention(PERSON, "Alice");
    const text = `**${token}** and \`${token}\` ${token} me@example.com foo${token}`;
    const mentions = findMentions(text);
    expect(mentions).toHaveLength(2);
    expect(mentions.every((m) => m.personId === PERSON && m.fallbackName === "Alice")).toBe(true);
    const segs = parseRichText(text);
    expect(segs.filter((seg) => seg.mentionId).map((seg) => seg.text)).toEqual(["@Alice", "@Alice"]);
    expect(segs.find((seg) => seg.code)?.mentionId).toBeUndefined();
    expect(findMentions(`\`${token}\``)).toEqual([]);
    expect(findMentions(`$${token}$`)).toEqual([]);
    expect(findMentions(`[${token}](https://example.com)`)).toEqual([]);
    expect(findMentions(`email${token}`)).toEqual([]);
  });

  it("leaves malformed or truncated tokens as literal text", () => {
    for (const bad of [
      "@[Alice](au-person:)",
      "@[Alice](au-person:bad id)",
      "@[Alice](au-person:p_abcdefghijklmnop",
      "@[Alice\\](au-person:p_abcdefghijklmnop)",
      "@[Alice](https://example.com)",
      "@[](au-person:p_abcdefghijklmnop)",
    ]) {
      expect(readMentionAt(bad, 0)).toBeNull();
      expect(findMentions(bad)).toEqual([]);
    }
  });

  it("renders readable plain exports and finds display names in search", () => {
    const token = encodeMention(PERSON, "Alice");
    const text = `Follow up with ${token} today`;
    expect(mentionsToPlainText(text)).toBe("Follow up with @Alice today");
    expect(findSearchMatch(text, "alice")).toEqual({ index: text.indexOf("Alice"), length: 5 });
    expect(findSearchMatch(text, "@alice")?.index).toBe(text.indexOf("@["));
    expect(findSearchMatch(text, "bob")).toBeNull();
    const nodes = [{ text, children: [] }];
    expect(toMarkdown(nodes)).toBe("- Follow up with @Alice today");
    expect(toPlainText(nodes)).toBe("Follow up with @Alice today");
    expect(stripMentionLinks(nodes)[0]?.text).toBe("Follow up with @Alice today");
  });
});
