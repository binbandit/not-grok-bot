export const appName = "Not Grok Bot";
export const docsRoute = "/docs";

/** Where the site is served from (next.config.ts). Next adds it to links; hand-built URLs need it. */
export const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

const LEADING_SLASH = /^\//u;

/** A file in public/, as the browser asks for it. */
export const asset = (path: string) =>
  `${basePath}/${path.replace(LEADING_SLASH, "")}`;

export const gitConfig = {
  user: "binbandit",
  repo: "not-grok-bot",
  branch: "main",
};

export const repoUrl = `https://github.com/${gitConfig.user}/${gitConfig.repo}`;

/** A file in the repo on GitHub, e.g. `src/shared/ngb.d.ts`. */
export const repoFile = (path: string) =>
  `${repoUrl}/blob/${gitConfig.branch}/${path}`;
