import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  chooseBinDir,
  inspectLink,
  installLink,
  removeLink,
} from "@/local-api/command";

let root = "";
let launcher = "";
let bin = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ngb-command-"));
  launcher = join(root, "app", "ngb");
  bin = join(root, "bin");
  mkdirSync(join(root, "app"));
  writeFileSync(launcher, "#!/bin/sh\n# Not Grok Bot's ngb command.\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("chooseBinDir takes the first writable folder on the PATH, else the first choice", () => {
  const candidates = ["/home/.local/bin", "/home/bin", "/opt/homebrew/bin"];
  expect(
    chooseBinDir(
      candidates,
      ["/usr/bin", "/opt/homebrew/bin", "/home/bin"],
      () => true
    )
  ).toBe("/home/bin");
  expect(
    chooseBinDir(candidates, ["/home/bin/"], (dir) => dir !== "/home/bin")
  ).toBe("/home/.local/bin");
});

test("installs a link, makes its folder, and removes only its own", () => {
  const link = installLink(bin, launcher);
  expect(readlinkSync(link)).toBe(launcher);
  expect(inspectLink(link, launcher)).toBe("installed");
  // Installing again is fine.
  installLink(bin, launcher);
  removeLink(link, launcher);
  expect(existsSync(link)).toBe(false);
  expect(inspectLink(link, launcher)).toBe("missing");
});

test("a link left by a moved app is replaced; someone else's ngb is left alone", () => {
  mkdirSync(bin);
  const link = join(bin, "ngb");
  symlinkSync(join(root, "Old.app", "cli", "ngb"), link);
  expect(inspectLink(link, launcher)).toBe("stale");
  installLink(bin, launcher);
  expect(readlinkSync(link)).toBe(launcher);

  rmSync(link);
  writeFileSync(link, "#!/bin/sh\necho other tool\n");
  expect(inspectLink(link, launcher)).toBe("taken");
  expect(() => installLink(bin, launcher)).toThrow("is another program");
  removeLink(link, launcher);
  expect(existsSync(link)).toBe(true);
});

test("won't link a launcher that isn't built", () => {
  expect(() => installLink(bin, join(root, "missing", "ngb"))).toThrow(
    "isn't built"
  );
});
