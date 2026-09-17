import { readFile } from "node:fs/promises";
import { Glob } from "bun";
import { createGetUrl, getSlugs } from "fumadocs-core/source";
import aliases from "../page-aliases.json" with { type: "json" };

const output = new URL("../build/client/", import.meta.url);
const content = new URL("../content/docs/", import.meta.url);
const getUrl = createGetUrl("/docs");
const canonical = new Set();
const pages = new Map();
const errors = [];

for await (const file of new Glob("**/*.mdx").scan(content.pathname)) {
  canonical.add(getUrl(getSlugs(file)));
}

for (const [alias, target] of Object.entries(aliases)) {
  if (canonical.has(getUrl(alias.split("/")))) {
    errors.push(`Alias shadows a canonical page: ${alias}`);
  }

  if (!canonical.has(getUrl(target.split("/").filter(Boolean)))) {
    errors.push(`Alias has no canonical target: ${alias} -> ${target}`);
  }
}

for await (const file of new Glob("docs/**/index.html").scan(output.pathname)) {
  const path = `/${file.slice(0, -"/index.html".length)}`;
  const ids = new Set();
  const links = new Set();
  const html = await readFile(new URL(file, output), "utf8");

  await new HTMLRewriter()
    .on("[id]", {
      element(element) {
        const id = element.getAttribute("id");

        if (ids.has(id)) errors.push(`Duplicate anchor: ${path}#${id}`);

        ids.add(id);
      },
    })
    .on("a[href]", {
      element(element) {
        links.add(element.getAttribute("href"));
      },
    })
    .transform(new Response(html))
    .text();

  pages.set(path, { ids, links });
}

function checkLink(from, href) {
  const url = new URL(href, `https://yello.sh${from}`);

  if (
    url.origin !== "https://yello.sh" ||
    !/^\/docs(?:\/|$)/.test(url.pathname)
  ) {
    return false;
  }

  const target = pages.get(url.pathname.replace(/\/$/, ""));

  if (!target) {
    errors.push(`Missing page: ${from} -> ${href}`);
  } else if (
    url.hash &&
    !target.ids.has(decodeURIComponent(url.hash.slice(1)))
  ) {
    errors.push(`Missing anchor: ${from} -> ${href}`);
  }

  return true;
}

let linkCount = 0;

for (const [path, page] of pages) {
  for (const href of page.links) {
    if (checkLink(path, href)) linkCount++;
  }
}

const index = await readFile(new URL("llms.txt", output), "utf8");
const full = await readFile(new URL("llms-full.txt", output), "utf8");
const search = JSON.parse(
  await readFile(new URL("api/search", output), "utf8"),
);
const indexed = new Set();

for (const entry of Object.values(search.docs.docs)) {
  checkLink("/api/search", entry.url);

  if (entry.type === "page") indexed.add(entry.url);

  if (!canonical.has(entry.page_id)) {
    errors.push(`Noncanonical page in search: ${entry.page_id}`);
  }
}

async function markdown(path) {
  return readFile(new URL(`llms.mdx${path}/content.md`, output), "utf8");
}

for (const path of canonical) {
  if (!pages.has(path)) errors.push(`No HTML for ${path}`);

  if (!indexed.has(path)) errors.push(`No search entry for ${path}`);

  if (!index.includes(`](${path})`))
    errors.push(`No LLM index entry for ${path}`);

  const text = await markdown(path);

  if (!text.startsWith("# ") || !text.includes(`(${path})`)) {
    errors.push(`Invalid Markdown export for ${path}`);
  }

  if (full.split(text).length !== 2) {
    errors.push(`Full LLM export must contain ${path} exactly once`);
  }
}

for (const [alias, target] of Object.entries(aliases)) {
  const oldPath = getUrl(alias.split("/"));
  const newPath = getUrl(target.split("/").filter(Boolean));

  if (!pages.has(oldPath)) errors.push(`No compatibility HTML for ${oldPath}`);

  if (index.includes(`](${oldPath})`))
    errors.push(`Alias in LLM index: ${oldPath}`);

  if ((await markdown(oldPath)) !== (await markdown(newPath))) {
    errors.push(`Alias Markdown differs from canonical content: ${oldPath}`);
  }
}

if (errors.length > 0) {
  throw new Error(
    `Documentation validation failed:\n${[...new Set(errors)].join("\n")}`,
  );
}

console.log(
  `Checked ${canonical.size} canonical pages, ${Object.keys(aliases).length} aliases, ${linkCount} internal links, search, and Markdown exports.`,
);
