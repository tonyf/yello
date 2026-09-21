import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";

it("production server code cannot import client PII detection", async () => {
	const root = new URL("../../..", import.meta.url);
	const files = await readdir(root, { recursive: true });
	const production = files.filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));

	for (const file of production) {
		const source = await readFile(join(root.pathname, file), "utf8");
		expect(source, file).not.toMatch(
			/(?:@yellobook\/privacy\/detect|@huggingface\/transformers|detectPiiSpans|sanitizeChatMessageContent)/,
		);
	}
});
