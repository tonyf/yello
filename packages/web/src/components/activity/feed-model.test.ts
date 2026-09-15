import { expect, it } from "vitest";
import { extendFeedOrder } from "./feed-model";

it("inserts interleaving history by timestamp while retaining published timestamps and withholding new activity", () => {
	const published = [
		{ id: "recent", at: "2026-09-15" },
		{ id: "old-request", at: "2024-01-01" },
	];

	const result = extendFeedOrder(published, [
		{ id: "new-arrival", at: "2026-09-16" },
		{ id: "old-request", at: "2026-09-16" },
		published[0],
		{ id: "older-page", at: "2026-07-15" },
		{ id: "oldest", at: "2023-01-01" },
	]);

	expect(result).toEqual([
		published[0],
		{ id: "older-page", at: "2026-07-15" },
		published[1],
		{ id: "oldest", at: "2023-01-01" },
	]);
	expect(extendFeedOrder(result, result)).toBe(result);
});
