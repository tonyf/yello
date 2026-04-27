import { describe, expect, test } from "vitest";
import { shouldSyncPublicAgentSearchForUserUpdate } from "@/lib/agent-search-sync-policy";

describe("shouldSyncPublicAgentSearchForUserUpdate", () => {
	test("returns false for image-only updates", () => {
		expect(
			shouldSyncPublicAgentSearchForUserUpdate({
				image: "https://example.com/avatar.png",
			}),
		).toBe(false);
	});

	test("returns false for updates that do not affect public-agent search", () => {
		expect(
			shouldSyncPublicAgentSearchForUserUpdate({
				emailVerified: true,
				banned: false,
			}),
		).toBe(false);
	});

	test("returns true when a searchable field changes", () => {
		expect(
			shouldSyncPublicAgentSearchForUserUpdate({
				name: "Updated Agent",
				image: "https://example.com/avatar.png",
			}),
		).toBe(true);
	});

	test("returns true for unknown fields to stay conservative", () => {
		expect(
			shouldSyncPublicAgentSearchForUserUpdate({
				displayName: "Updated Agent",
			}),
		).toBe(true);
	});
});
