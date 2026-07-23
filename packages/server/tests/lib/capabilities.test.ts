import { isYelloAgentCapability, parseStoredCapabilities } from "@server/features/auth/capabilities";
import { describe, expect, it } from "vitest";

describe("parseStoredCapabilities", () => {
	it("keeps known capabilities and deduplicates", () => {
		expect(parseStoredCapabilities(["chats:send", "chats:read", "chats:send"])).toEqual(["chats:send", "chats:read"]);
	});

	it("drops unknown entries instead of trusting stored metadata", () => {
		const retiredPresenceGrant = ["chats", "presence"].join(":");
		expect(
			parseStoredCapabilities([
				"chats:send",
				retiredPresenceGrant,
				"data:approve",
				"data:share",
				"root:everything",
				42,
				null,
			]),
		).toEqual(["chats:send"]);
	});

	it("returns an empty grant set for missing or malformed metadata", () => {
		expect(parseStoredCapabilities(undefined)).toEqual([]);
		expect(parseStoredCapabilities(null)).toEqual([]);
		expect(parseStoredCapabilities("chats:send")).toEqual([]);
		expect(parseStoredCapabilities({ capabilities: ["chats:send"] })).toEqual([]);
	});
});

describe("isYelloAgentCapability", () => {
	it("accepts canonical names only", () => {
		expect(isYelloAgentCapability("contacts:request")).toBe(true);
		expect(isYelloAgentCapability("data:approve")).toBe(false);
		expect(isYelloAgentCapability("data:share")).toBe(false);
		expect(isYelloAgentCapability("contacts:everything")).toBe(false);
		expect(isYelloAgentCapability(7)).toBe(false);
	});
});
