import {
	DEFAULT_CONTACT_POLICY,
	DEFAULT_PII_MODES,
	getConversationInstructions,
	getPiiRedactionCategories,
	normalizeContactPolicy,
	PII_CATEGORIES,
	parseContactPolicy,
	serializeContactPolicy,
} from "@server/features/contacts/contact-policy";
import { describe, expect, test } from "vitest";

const DEFAULT_REDACTION_CATEGORIES = PII_CATEGORIES.filter((category) => DEFAULT_PII_MODES[category] === "redact");

describe("contact policy", () => {
	test("defaults to the spec PII mode map", () => {
		expect(parseContactPolicy(null)).toEqual(DEFAULT_CONTACT_POLICY);
		expect(getPiiRedactionCategories(DEFAULT_CONTACT_POLICY)).toEqual(DEFAULT_REDACTION_CATEGORIES);
	});

	test("passes through v2 policies and fills missing categories from defaults", () => {
		const policy = normalizeContactPolicy({
			version: 2,
			rules: {
				communication: {
					pii: {
						modes: { email: "ask", url: "deny", person: "redact" },
					},
				},
			},
		});

		expect(policy).toEqual({
			version: 2,
			rules: {
				communication: {
					pii: {
						modes: {
							...DEFAULT_PII_MODES,
							email: "ask",
							url: "deny",
							person: "redact",
						},
					},
				},
			},
		});
	});

	test("clamps invalid tier-2 modes to the category default", () => {
		const policy = normalizeContactPolicy({
			version: 2,
			rules: {
				communication: {
					pii: {
						modes: { person: "ask", address: "deny", date: "redact" },
					},
				},
			},
		});

		expect(policy.rules.communication?.pii?.modes.person).toBe("allow");
		expect(policy.rules.communication?.pii?.modes.address).toBe("allow");
		expect(policy.rules.communication?.pii?.modes.date).toBe("redact");
	});

	test("non-v2 policies normalize to the default policy (no legacy compat, pre-launch)", () => {
		const legacyV1 = {
			version: 1,
			rules: {
				communication: {
					pii: { mode: "redact", categories: ["email", "phone"] },
				},
			},
		};

		expect(normalizeContactPolicy(legacyV1)).toEqual(DEFAULT_CONTACT_POLICY);
		expect(normalizeContactPolicy({ version: 3 })).toEqual(DEFAULT_CONTACT_POLICY);
		expect(normalizeContactPolicy("nonsense")).toEqual(DEFAULT_CONTACT_POLICY);
		expect(parseContactPolicy("not json")).toEqual(DEFAULT_CONTACT_POLICY);
	});

	test("ignores categories-only PII input even when it claims the current version", () => {
		const categoriesOnlyRules = {
			rules: {
				communication: {
					pii: { categories: ["email", "phone"] },
				},
			},
		};

		expect(normalizeContactPolicy(categoriesOnlyRules)).toEqual(DEFAULT_CONTACT_POLICY);
		expect(normalizeContactPolicy({ version: 2, ...categoriesOnlyRules })).toEqual(DEFAULT_CONTACT_POLICY);
	});

	test("serialization round-trips v2 and ignores unknown mode values", () => {
		const serialized = serializeContactPolicy({
			version: 2,
			rules: {
				communication: {
					pii: {
						modes: { email: "ask", api_key: "redact", ssn: "shout" },
					},
				},
			},
		});

		expect(JSON.parse(serialized)).toEqual({
			version: 2,
			rules: {
				communication: {
					pii: {
						modes: {
							...DEFAULT_PII_MODES,
							email: "ask",
							api_key: "redact",
						},
					},
				},
			},
		});
	});

	test("normalizes natural-language review instructions", () => {
		const policy = normalizeContactPolicy({
			version: 2,
			rules: {
				communication: {
					instructions: {
						mode: "review",
						text: "  Only discuss scheduling.  ",
					},
				},
			},
		});

		expect(getConversationInstructions(policy)).toBe("Only discuss scheduling.");
		expect(JSON.parse(serializeContactPolicy(policy))).toEqual(policy);
	});
});
