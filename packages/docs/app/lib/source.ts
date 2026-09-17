import { loader } from "fumadocs-core/source";
import { defineDocs } from "fumadocs-mdx/macro";
import pageAliases from "../../page-aliases.json";
import { docsContentRoute, docsRoute } from "./shared";

export const docs = defineDocs({
  dir: "content/docs",
  docs: {
    async: true,
    postprocess: {
      includeProcessedMarkdown: true,
    },
  },
});

export const source = loader({
  source: docs.toFumadocsSource(),
  baseUrl: docsRoute,
});

// Resolve old links without indexing another copy of the article. Keeping the
// original URL also preserves fragments in static HTML and Markdown exports.
export function getPage(slugs: string[]) {
  const aliases: Record<string, string> = pageAliases;
  const path = slugs.join("/");
  const canonical = Object.hasOwn(aliases, path) ? aliases[path] : path;

  return source.getPage(canonical.split("/").filter(Boolean));
}

export function getPageMarkdownUrl(page: (typeof source)["$inferPage"]) {
  const segments = [...page.slugs, "content.md"];

  return {
    segments,
    url:
      "/" +
      [page.locale, ...docsContentRoute.split("/"), ...segments]
        .filter(Boolean)
        .join("/"),
  };
}

export async function getLLMText(page: (typeof source)["$inferPage"]) {
  const data = page.data as typeof page.data & {
    getText(type: "processed"): Promise<string>;
  };
  const processed = await data.getText("processed");

  return `# ${page.data.title} (${page.url})

${processed}`;
}
