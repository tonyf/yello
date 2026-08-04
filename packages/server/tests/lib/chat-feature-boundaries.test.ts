import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const sourceRoot = join(import.meta.dirname, "../../src");

describe("chat feature boundaries", () => {
	test("keeps the chat feature limited to access and message primitives", () => {
		expect(readdirSync(join(sourceRoot, "features/chat")).sort()).toEqual(["access.ts", "chat-message.ts"]);
	});

	test("does not retain imports from the removed aggregate modules", () => {
		const removed = [
			"features/chat/chats",
			"features/chat/presence",
			"features/chat/chat-permissions",
			"features/chat/conversation-policy",
		];
		const files = [
			join(sourceRoot, "api/chats.ts"),
			join(sourceRoot, "api/permissions.ts"),
			join(sourceRoot, "api/presence.ts"),
		];
		for (const file of files) {
			const source = readFileSync(file, "utf8");
			for (const path of removed) expect(source).not.toContain(path);
		}
	});
});
