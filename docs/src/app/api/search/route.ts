import { createFromSource } from "fumadocs-core/search/server";
import { source } from "@/lib/source";

export const revalidate = false;

// Exported as a file at build time and searched in the browser (components/search.tsx).
export const { staticGET: GET } = createFromSource(source, {
  language: "english",
});
