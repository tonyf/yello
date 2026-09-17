import { glob } from "node:fs/promises";
import type { Config } from "@react-router/dev/config";
import { createGetUrl, getSlugs } from "fumadocs-core/source";
import pageAliases from "./page-aliases.json";

const getUrl = createGetUrl("/docs");

export default {
  ssr: false,
  async prerender({ getStaticPaths }) {
    const paths: string[] = [];
    const excluded: string[] = [];

    for (const path of getStaticPaths()) {
      if (!excluded.includes(path)) paths.push(path);
    }

    for await (const entry of glob("**/*.mdx", { cwd: "content/docs" })) {
      const slugs = getSlugs(entry);
      paths.push(
        getUrl(slugs),
        `/llms.mdx/docs/${[...slugs, "content.md"].join("/")}`,
      );
    }

    for (const alias of Object.keys(pageAliases)) {
      paths.push(`/docs/${alias}`, `/llms.mdx/docs/${alias}/content.md`);
    }

    return [...new Set(paths)];
  },
} satisfies Config;
