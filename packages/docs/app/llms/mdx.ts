import { getLLMText, getPage } from "@/lib/source";
import type { Route } from "./+types/mdx";

export async function loader({ params }: Route.LoaderArgs) {
  const slugs = params["*"].split("/").filter((v) => v.length > 0);
  // remove the appended "content.md"
  slugs.pop();
  const page = getPage(slugs);
  if (!page) {
    return new Response("not found", { status: 404 });
  }
  return new Response(await getLLMText(page), {
    headers: {
      "Content-Type": "text/markdown",
    },
  });
}
