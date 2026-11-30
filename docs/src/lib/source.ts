import { llms, loader } from "fumadocs-core/source";
import { metaSchema, pageSchema } from "fumadocs-core/source/schema";
import { defineDocs } from "fumadocs-mdx/macro";
import { docsRoute } from "@/lib/shared";

const docs = defineDocs({
  dir: "content/docs",
  docs: {
    schema: pageSchema,
    // Each page as Markdown, for llms.txt and the "Copy Markdown" button.
    postprocess: { includeProcessedMarkdown: true },
  },
  meta: { schema: metaSchema },
});

export const source = loader({
  baseUrl: docsRoute,
  source: docs.toFumadocsSource(),
});

/** A page's Markdown or a text file, which live under /llms.mdx. */
const MARKDOWN_URL = /^\/.*\.(?:md|txt)$/u;

export const docsLlms = llms(source, {
  renderPage: async (page) =>
    `# ${page.data.title} (${page.url})\n\n${await page.data.getText("processed")}`,
  // Pages link to their Markdown under /llms.mdx.
  renderUrl: (item) =>
    MARKDOWN_URL.test(item.url) ? `/llms.mdx${item.url}` : item.url,
});
