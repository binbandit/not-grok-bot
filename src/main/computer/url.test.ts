import { expect, test } from "bun:test";
import { toUrl } from "@/computer/url";

test("toUrl turns address-bar input into a URL or a search", () => {
  expect(toUrl("https://example.com/a")).toBe("https://example.com/a");
  expect(toUrl("example.com/docs")).toBe("https://example.com/docs");
  expect(toUrl("localhost:5173")).toBe("http://localhost:5173");
  expect(() => toUrl("file:///Users/me/.ssh/id_ed25519")).toThrow(
    "Only web pages"
  );
  expect(() => toUrl("chrome://settings")).toThrow("Only web pages");
  expect(toUrl("electron offscreen rendering")).toBe(
    "https://search.brave.com/search?q=electron%20offscreen%20rendering"
  );
});
