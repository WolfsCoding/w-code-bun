import { expect, test } from "bun:test";
import { privacyOf, readLink, readTyped } from "./link";

const key = "k".repeat(43);

test("a scanned link gives the address, the code and the relay's key", () => {
  expect(readLink("http://192.168.1.5:4780/pair#ABCD-EFGH-JKMN")).toEqual({
    url: "http://192.168.1.5:4780",
    code: "ABCD-EFGH-JKMN",
  });
  expect(readLink(` https://relay.example.com/w/pair#ABCD-EFGH-JKMN.${key}\n`)).toEqual({
    url: "https://relay.example.com/w",
    code: "ABCD-EFGH-JKMN",
    relayKey: key,
  });
  for (const bad of [
    "",
    "hello",
    "https://example.com",
    "https://example.com/pair",
    "javascript:alert(1)/pair#ABCD-EFGH-JKMN",
    "http://192.168.1.5@evil.example/pair#ABCD-EFGH-JKMN",
    "http://192.168.1.5:99999/pair#ABCD-EFGH-JKMN",
    "https://a.example?x=/pair#ABCD-EFGH-JKMN",
    "https://a.example\\@b.example/pair#ABCD-EFGH-JKMN",
  ])
    expect(() => readLink(bad)).toThrow("not a W Code pairing link");
});

test("what is typed becomes the same link", () => {
  const typed = { url: "http://192.168.1.5:4780", code: "abcd efgh jkmn" };
  for (const address of [
    "192.168.1.5:4780",
    " http://192.168.1.5:4780/ ",
    "http://192.168.1.5:4780/pair",
  ])
    expect(readTyped(address, " abcd efgh jkmn ")).toEqual(typed);
  expect(readTyped("Desk.tail1.ts.net", "x").url).toBe("https://desk.tail1.ts.net");
  expect(readTyped("https://desk.tail1.ts.net/pair#ABCD-EFGH-JKMN", "").code).toBe("ABCD-EFGH-JKMN");
  expect(() => readTyped("", "x")).toThrow("Enter the address");
  expect(() => readTyped("192.168.1.5", " ")).toThrow("Enter the address");
});

test("plain HTTP only goes to a private network or the tailnet, never to a name or a public address", () => {
  for (const host of [
    "10.0.0.8",
    "172.16.0.1",
    "172.31.9.9",
    "192.168.0.2",
    "169.254.1.1",
    "100.64.0.1",
  ])
    expect(readTyped("http://" + host, "x").url).toBe("http://" + host);
  for (const host of [
    "8.8.8.8",
    "172.32.0.1",
    "192.169.0.1",
    "100.128.0.1",
    "example.com",
    "10.evil.example",
  ])
    expect(() => readTyped("http://" + host, "x")).toThrow("not encrypted");
  expect(() => readLink(`http://relay.example.com/pair#ABCD-EFGH-JKMN.${key}`)).toThrow("not encrypted");
});

test("the app knows which connections others on the network can read", () => {
  expect(privacyOf({ url: "http://192.168.1.5:4780" })).toBe("open");
  expect(privacyOf({ url: "http://100.100.1.2:4780" })).toBe("tailnet");
  expect(privacyOf({ url: "https://desk.tail1.ts.net" })).toBe("https");
  expect(privacyOf({ url: "http://192.168.1.5:4790", relayKey: key })).toBe("relay");
});
