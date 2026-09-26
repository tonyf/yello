import { describe, expect, test } from "vitest";
import { analyticsPageForPath } from "./analytics";

describe("analyticsPageForPath", () => {
	test("classifies every settings view", () => {
		expect(
			["account", "security", "api-keys", "organizations", "billing", "privacy"].map((view) =>
				analyticsPageForPath(`/dashboard/settings/${view}`),
			),
		).toEqual([
			"settings_account",
			"settings_security",
			"settings_api_keys",
			"settings_organizations",
			"settings_billing",
			"settings_privacy",
		]);
	});
});
