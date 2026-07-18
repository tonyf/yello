import { describe, expect, test } from "bun:test";
import { formatInternalDescriptionLine } from "./show";

describe("formatInternalDescriptionLine", () => {
	test("formats owner-only internal descriptions", () => {
		expect(formatInternalDescriptionLine({ agentInternalDescription: "Team purpose" })).toBe(
			"internal: Team purpose",
		);
	});

	test("omits the line when the API response omits the field", () => {
		expect(formatInternalDescriptionLine({})).toBeNull();
		expect(formatInternalDescriptionLine(null)).toBeNull();
	});
});
