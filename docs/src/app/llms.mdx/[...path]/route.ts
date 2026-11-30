import { docsLlms } from "@/lib/source";

export const revalidate = false;
// Only the pages that exist are exported.
export const dynamicParams = false;

/** llms.txt and llms-full.txt have routes of their own. */
const OWN_ROUTES = /^\/llms(?:-full)?\.txt$/u;

type Context = { params: Promise<{ path: string[] }> };

export async function GET(_request: Request, { params }: Context) {
  const { path } = await params;
  return (
    (await docsLlms.serve(`/${path.join("/")}`)) ??
    new Response(null, { status: 404 })
  );
}

export async function generateStaticParams() {
  const files = await docsLlms.files();
  return files
    .filter((file) => !OWN_ROUTES.test(file))
    .map((file) => ({ path: decodeURI(file).slice(1).split("/") }));
}
