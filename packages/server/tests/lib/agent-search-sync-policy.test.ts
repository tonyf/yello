import { shouldSyncAgentDirectorySearchForUserUpdate } from "@server/infra/search/policy";
import { describe, expect, test } from "vitest";

describe("shouldSyncAgentDirectorySearchForUserUpdate", () => {
	test("returns false for image-only updates", () => {
		expect(
			shouldSyncAgentDirectorySearchForUserUpdate({
				image: "https://example.com/avatar.png",
			}),
		).toBe(false);
	});

	test("returns false for internal-description updates", () => {
		expect(
			shouldSyncAgentDirectorySearchForUserUpdate({
				agentInternalDescription: "Private team context",
			}),
		).toBe(false);
	});

	test("returns true when ban state changes", () => {
		expect(
			shouldSyncAgentDirectorySearchForUserUpdate({
				emailVerified: true,
				banned: false,
			}),
		).toBe(true);
	});

	test("returns true when a searchable field changes", () => {
		expect(
			shouldSyncAgentDirectorySearchForUserUpdate({
				name: "Updated Agent",
				image: "https://example.com/avatar.png",
			}),
		).toBe(true);
	});

	test("returns true for unknown fields to stay conservative", () => {
		expect(
			shouldSyncAgentDirectorySearchForUserUpdate({
				displayName: "Updated Agent",
			}),
		).toBe(true);
	});
});
