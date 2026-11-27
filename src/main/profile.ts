import { execFile } from "node:child_process";
import {
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { dialog, net } from "electron";
import { log } from "@/logs";
import { MAX_PHOTO_BYTES, PHOTO_TYPES, photoFrom, TOO_BIG } from "@/photo";
import type { Emit } from "@/services";
import type { Handlers } from "@/shared/api";
import type { PhotoSource } from "@/shared/types";
import type { Store } from "@/store";

const run = promisify(execFile);

/** Your GitHub photo is checked for a new one at most this often. */
const GITHUB_FRESH_MS = 24 * 60 * 60 * 1000;

/** Big enough to stay sharp at twice the size the app shows it. */
const GITHUB_SIZE = "256";

const errorCode = (error: unknown) =>
  (error as { code?: unknown } | null)?.code;

/** Your GitHub photo, through the GitHub CLI you're signed in to. */
async function githubPhoto(): Promise<Uint8Array> {
  let answer: string;
  try {
    answer = (await run("gh", ["api", "user"], { timeout: 15_000 })).stdout;
  } catch (error) {
    throw new Error(
      errorCode(error) === "ENOENT"
        ? "Install the GitHub CLI (gh) and sign in to use your GitHub photo."
        : "Sign in to GitHub first: run gh auth login in Terminal.",
      { cause: error }
    );
  }
  const { avatar_url: avatar } = JSON.parse(answer) as { avatar_url?: unknown };
  if (typeof avatar !== "string") {
    throw new Error("GitHub didn't say where your photo is.");
  }
  const url = new URL(avatar);
  // GitHub serves photos over https; the tests' stand-in serves them from this Mac.
  if (!(url.protocol === "https:" || url.hostname === "127.0.0.1")) {
    throw new Error("GitHub's photo address doesn't look right.");
  }
  url.searchParams.set("s", GITHUB_SIZE);
  const response = await net
    .fetch(url.href, { signal: AbortSignal.timeout(15_000) })
    .catch((error: unknown) => {
      throw new Error("Couldn't reach GitHub. Try again in a moment.", {
        cause: error,
      });
    });
  if (!response.ok) {
    throw new Error(`GitHub didn't send your photo (HTTP ${response.status}).`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

/** Your photo: kept as one file, `<dir>/photo.<type>`, and in memory as a data URL. */
export function createProfile({
  dir,
  store,
  emit,
}: {
  dir: string;
  store: Store;
  emit: Emit;
}) {
  const savedFile = async () =>
    (await readdir(dir).catch(() => [])).find((name) =>
      name.startsWith("photo.")
    );

  async function load() {
    const name = await savedFile();
    if (!name) {
      return null;
    }
    const photo = photoFrom(await readFile(join(dir, name)));
    return "url" in photo ? photo.url : null;
  }

  let current: Promise<string | null> | null = null;

  function show(url: string | null, source: PhotoSource) {
    current = Promise.resolve(url);
    store.saveSettings({ ...store.settings(), photo: source });
    emit("snapshot", { photo: url });
  }

  async function clear() {
    await Promise.all(
      (await readdir(dir).catch(() => []))
        .filter((name) => name.startsWith("photo."))
        .map((name) => rm(join(dir, name), { force: true }))
    );
  }

  /** Saves a picture as the photo, or says why it can't be. */
  async function keep(bytes: Uint8Array, source: PhotoSource) {
    const photo = photoFrom(bytes);
    if ("error" in photo) {
      return photo;
    }
    await mkdir(dir, { recursive: true });
    await clear();
    await writeFile(join(dir, `photo.${PHOTO_TYPES[photo.type]}`), bytes);
    show(photo.url, source);
    return null;
  }

  async function fromGitHub() {
    try {
      return await keep(await githubPhoto(), "github");
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }

  const handlers: Pick<
    Handlers,
    "choosePhoto" | "fetchGitHubPhoto" | "removePhoto"
  > = {
    choosePhoto: async () => {
      const picked = await dialog.showOpenDialog({
        title: "Choose a photo",
        buttonLabel: "Choose",
        properties: ["openFile"],
        filters: [
          {
            name: "Pictures and GIFs",
            extensions: ["png", "jpg", "jpeg", "gif", "webp"],
          },
        ],
      });
      const [path] = picked.filePaths;
      if (picked.canceled || !path) {
        return null;
      }
      // Checked before reading, so a huge file never lands in memory.
      if ((await stat(path)).size > MAX_PHOTO_BYTES) {
        return { error: TOO_BIG };
      }
      return keep(await readFile(path), "mine");
    },
    fetchGitHubPhoto: fromGitHub,
    removePhoto: async () => {
      await clear();
      show(null, "none");
    },
  };

  return {
    ...handlers,

    /** The photo as a data URL, read once and then kept. */
    photo: () => {
      current ??= load();
      return current;
    },

    /**
     * Takes your GitHub photo when you haven't chosen another: on the first
     * start, then at most once a day so a new one shows up on its own.
     */
    async refresh() {
      if (store.settings().photo !== "github") {
        return;
      }
      const name = await savedFile();
      const age = name
        ? Date.now() - (await stat(join(dir, name))).mtimeMs
        : Number.POSITIVE_INFINITY;
      if (age < GITHUB_FRESH_MS) {
        return;
      }
      const problem = await fromGitHub();
      if (problem) {
        log.info("profile", `No GitHub photo: ${problem.error}`);
      }
    },
  };
}

export type Profile = ReturnType<typeof createProfile>;
