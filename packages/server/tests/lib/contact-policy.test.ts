import { describe, expect, test } from "vitest";
import {
	DEFAULT_CONTACT_POLICY,
	getConversationInstructions,
	getPiiRedactionCategories,
	normalizeContactPolicy,
	PII_CATEGORIES,
	parseContactPolicy,
	serializeContactPolicy,
} from "@/lib/contact-policy";

describe("contact policy", () => {
	test("defaults to common PII redaction", () => {
		expect(parseContactPolicy(null)).toEqual(DEFAULT_CONTACT_POLICY);
		expect(getPiiRedactionCategories(DEFAULT_CONTACT_POLICY)).toEqual([...PII_CATEGORIES]);
	});

	test("normalizes supported communication rules", () => {
		const policy = normalizeContactPolicy({
			version: 1,
			rules: {
				communication: {
					pii: {
						mode: "redact",
						categories: ["email", "email", "api_key", "unsupported"],
					},
				},
			},
		});

		expect(policy.rules.communication?.pii?.categories).toEqual(["email", "api_key"]);
		expect(JSON.parse(serializeContactPolicy(policy))).toEqual(policy);
	});

	test("expands legacy default category sets to the current taxonomy", () => {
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

		expect(policy.rules.communication?.pii?.categories).toEqual([...PII_CATEGORIES]);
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
