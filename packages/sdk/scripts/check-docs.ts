// Typechecks the SDK docs' ```ts examples against the SDK source so documented calls can't
// drift from the routes. Each page's blocks are joined in order into one module, so a page
// reads as one script: later blocks may use names that earlier blocks declared.
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dir, "..");

const docs = path.resolve(root, "../docs/content/docs");

const pages = [...new Bun.Glob("sdk/*.mdx").scanSync(docs), "reference/sdk.mdx"].sort();

// Inside the package, so dependencies such as zod and hono resolve from node_modules.
const dir = await mkdtemp(path.join(root, ".docs-check-"));

try {
	const files: string[] = [];

	for (const page of pages) {
		const text = await Bun.file(path.join(docs, page)).text();
		// ts or typescript fences, with or without attributes such as title="...".
		const blocks = [...text.matchAll(/^[ \t]*```(?:ts|typescript)\b[^\n]*\r?\n([\s\S]*?)^[ \t]*```/gm)].map(
			(match) => match[1],
		);

		// A guide page that loses its checked examples should fail, not pass silently.
		if (!blocks.length && page.startsWith("sdk/") && page !== "sdk/api-keys.mdx")
			throw new Error(`${page} has no \`\`\`ts examples to check`);

		if (!blocks.length) continue;
		const file = path.join(dir, `${page.replaceAll("/", "__").replace(/\.mdx$/, "")}.ts`);
		await Bun.write(file, `${blocks.join("\n")}\nexport {};\n`);
		files.push(file);
	}

	if (!files.length) throw new Error(`No \`\`\`ts examples found under ${docs}`);

	const server = path.resolve(root, "../server/src");

	await Bun.write(
		path.join(dir, "tsconfig.json"),
		JSON.stringify({
			extends: path.join(root, "tsconfig.json"),
			compilerOptions: {
				noUnusedLocals: false,
				paths: {
					"@yellobook/sdk": [path.join(root, "src/index.ts")],
					"@yellobook/server": [path.join(server, "index.ts")],
					"@yellobook/server/*": [path.join(server, "protocol/*")],
					"@server/*": [path.join(server, "*")],
				},
			},
			files,
			include: [],
		}),
	);

	await Bun.$`bunx tsc -p ${dir}`.cwd(root);
	console.log(`SDK docs examples typecheck (${files.length} pages).`);
} finally {
	await rm(dir, { recursive: true, force: true });
}
