import { describe, expect, test } from "vitest";
import {
	DEFAULT_CONTACT_POLICY,
	DEFAULT_PII_MODES,
	getConversationInstructions,
	getPiiRedactionCategories,
	normalizeContactPolicy,
	PII_CATEGORIES,
	parseContactPolicy,
	serializeContactPolicy,
} from "@/lib/contact-policy";

const DEFAULT_REDACTION_CATEGORIES = PII_CATEGORIES.filter((category) => DEFAULT_PII_MODES[category] === "redact");

describe("contact policy", () => {
	test("defaults to the spec PII mode map", () => {
		expect(parseContactPolicy(null)).toEqual(DEFAULT_CONTACT_POLICY);
		expect(getPiiRedactionCategories(DEFAULT_CONTACT_POLICY)).toEqual(DEFAULT_REDACTION_CATEGORIES);
	});

	test("upgrades v1 category rows to v2 modes without legacy expansion", () => {
		const policy = normalizeContactPolicy({
			version: 1,
			rules: {
				communication: {
					pii: {
						mode: "redact",
						categories: ["email", "ssn", "phone", "credit_card", "api_key"],
					},
				},
			},
		});

		expect(policy.version).toBe(2);
		expect(policy.rules.communication?.pii?.modes).toEqual({
			...DEFAULT_PII_MODES,
			email: "redact",
			ssn: "redact",
			phone: "redact",
			credit_card: "redact",
			api_key: "redact",
			person: "allow",
			address: "allow",
			date: "allow",
			url: "allow",
			account_number: "redact",
			secret: "redact",
		});
	});

	test("v1 legacy categories absent from the redact list upgrade to allow, not defaults", () => {
		// v1 resolution treated an unlisted category as allow; the upgrade must
		// preserve that explicit choice for the categories v1 could express.
		const policy = normalizeContactPolicy({
			version: 1,
			rules: {
				communication: {
					pii: {
						mode: "redact",
						categories: ["email", "ssn"],
					},
				},
			},
		});

		expect(policy.rules.communication?.pii?.modes).toMatchObject({
			email: "redact",
			ssn: "redact",
			phone: "allow",
			credit_card: "allow",
			api_key: "allow",
			// Categories v1 never knew about take the spec defaults.
			account_number: "redact",
			secret: "redact",
			url: "allow",
		});
	});

	test("applies v1 modes overrides during upgrade", () => {
		const policy = normalizeContactPolicy({
			version: 1,
			rules: {
				communication: {
					pii: {
						mode: "redact",
						categories: ["email", "phone"],
						modes: { email: "ask", phone: "allow", url: "deny", person: "ask" },
					},
				},
			},
		});

		expect(policy.rules.communication?.pii?.modes).toMatchObject({
			email: "ask",
			phone: "allow",
			url: "deny",
			person: "allow",
			account_number: "redact",
			secret: "redact",
		});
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

	test("serializes upgraded policies as v2", () => {
		const serialized = serializeContactPolicy({
			version: 1,
			rules: {
				communication: {
					pii: {
						mode: "redact",
						categories: ["email", "api_key", "unsupported"],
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
							email: "redact",
							api_key: "redact",
							// Legacy categories absent from the v1 redact list resolved to allow.
							ssn: "allow",
							phone: "allow",
							credit_card: "allow",
						},
					},
				},
			},
		});
	});

	test("normalizes natural-language review instructions", () => {
		const policy = normalizeContactPolicy({
			version: 1,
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
