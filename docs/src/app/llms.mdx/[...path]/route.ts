import { docsLlms } from "@/lib/source";

export const revalidate = false;
// Only the pages that exist are exported.
export const dynamicParams = false;

type Context = { params: Promise<{ path: string[] }> };

export async function GET(_request: Request, { params }: Context) {
  const { path } = await params;
  return (await docsLlms.serve(`/${path.join("/")}`)) ?? new Response(null, { status: 404 });
}

export async function generateStaticParams() {
  const files = await docsLlms.files();
  // llms.txt and llms-full.txt have routes of their own.
  return files
    .filter((file) => !/^\/llms(-full)?\.txt$/u.test(file))
    .map((file) => ({ path: decodeURI(file).slice(1).split("/") }));
}
