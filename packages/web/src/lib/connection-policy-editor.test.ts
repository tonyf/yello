import { DEFAULT_PII_MODES } from "@yellobook/privacy/policy";
import { describe, expect, test } from "vitest";
import { connectionPolicyModes } from "./connection-policy-editor";

describe("connection policy mode editor", () => {
	test("loads every explicit mode for editing", () => {
		const modes = connectionPolicyModes({
			version: 1,
			rules: { communication: { pii: { modes: { email: "ask", phone: "allow", secret: "deny" } } } },
		});

		expect(modes.email).toBe("ask");
		expect(modes.phone).toBe("allow");
		expect(modes.secret).toBe("deny");
	});

	test("uses effective defaults when a normalized policy omits communication rules", () => {
		expect(connectionPolicyModes({ version: 1, rules: {} })).toEqual(DEFAULT_PII_MODES);
	});
});
