import { describe, expect, test } from "vitest";
import { createChatReadCursorProgress } from "./chat-read-cursor";

describe("chat read cursor progress", () => {
	test("allows the same sequence to retry after the request fails", () => {
		const progress = createChatReadCursorProgress();

		expect(progress.begin("agent-1", 12)).toBe(true);
		expect(progress.begin("agent-1", 12)).toBe(false);
		progress.fail("agent-1", 12);
		expect(progress.begin("agent-1", 12)).toBe(true);
	});

	test("does not let late responses regress or clear newer in-flight progress", () => {
		const progress = createChatReadCursorProgress();

		expect(progress.begin("agent-1", 5)).toBe(true);
		expect(progress.begin("agent-1", 7)).toBe(true);
		progress.succeed("agent-1", 5, 5);
		expect(progress.begin("agent-1", 6)).toBe(false);
		progress.succeed("agent-1", 7, 7);
		progress.succeed("agent-1", 5, 5);
		expect(progress.begin("agent-1", 7)).toBe(false);
	});

	test("tracks acting participants independently", () => {
		const progress = createChatReadCursorProgress();

		expect(progress.begin("agent-1", 9)).toBe(true);
		expect(progress.begin("agent-2", 9)).toBe(true);
		progress.succeed("agent-1", 9, 9);
		expect(progress.begin("agent-1", 8)).toBe(false);
		expect(progress.begin("agent-2", 10)).toBe(true);
	});
});
