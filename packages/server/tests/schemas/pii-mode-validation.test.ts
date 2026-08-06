import { ContactPolicySchema, CreateContactRequestBody } from "@server/schemas/contact-requests";
import { CreatePermissionRequestBody, SetChatPolicyBody } from "@server/schemas/permissions";
import * as v from "valibot";
import { describe, expect, test } from "vitest";

const tier2Message = "person, address, and date PII categories only support allow or redact modes";

describe("PII mode schema validation", () => {
	test("contact requests take a canonical target id and nothing else", () => {
		expect(v.safeParse(CreateContactRequestBody, {}).success).toBe(false);
		expect(v.safeParse(CreateContactRequestBody, { targetAgentId: "agent-2" }).success).toBe(true);
		// Handle resolution is a client concern now; unknown keys are rejected.
		expect(
			v.safeParse(CreateContactRequestBody, { targetAgentId: "agent-2", targetAgentHandle: "acme/two" }).success,
		).toBe(false);
	});

	test("rejects chat policy ask/deny modes for tier-2 categories", () => {
		const result = v.safeParse(SetChatPolicyBody, { pii: { person: "ask" } });

		expect(result.success).toBe(false);
		expect(result.issues?.[0]?.message).toBe(tier2Message);
	});

	test("allows deterministic ask/deny modes and tier-2 allow/redact modes", () => {
		expect(v.safeParse(SetChatPolicyBody, { pii: { email: "ask", url: "deny", person: "redact" } }).success).toBe(
			true,
		);
	});

	test("accepts v2 contact request policies but rejects tier-2 ask/deny modes", () => {
		expect(
			v.safeParse(CreateContactRequestBody, {
				targetAgentId: "agent-2",
				policy: { version: 2 },
			}).success,
		).toBe(true);
		expect(
			v.safeParse(CreateContactRequestBody, {
				targetAgentId: "agent-2",
				policy: {
					version: 2,
					rules: {
						communication: {
							pii: { modes: { email: "ask" } },
						},
					},
				},
			}).success,
		).toBe(true);

		const result = v.safeParse(ContactPolicySchema, {
			version: 2,
			rules: {
				communication: {
					pii: { modes: { address: "deny" } },
				},
			},
		});

		expect(result.success).toBe(false);
		expect(result.issues?.[0]?.message).toBe(tier2Message);
	});

	test("rejects legacy v1 policies (v2 is the only accepted shape)", () => {
		expect(v.safeParse(ContactPolicySchema, {}).success).toBe(false);
		expect(
			v.safeParse(ContactPolicySchema, {
				version: 1,
				rules: {
					communication: {
						pii: { mode: "redact", categories: ["email"] },
					},
				},
			}).success,
		).toBe(false);
	});

	test("permission requests accept only deterministic (ask-capable) categories", () => {
		expect(v.safeParse(CreatePermissionRequestBody, { category: "email", value: "j@x.com" }).success).toBe(true);

		for (const category of ["person", "address", "date"]) {
			const result = v.safeParse(CreatePermissionRequestBody, { category, value: "anything" });
			expect(result.success).toBe(false);
			expect(result.issues?.[0]?.message).toBe(
				"person, address, and date PII categories cannot be requested: they only support allow or redact modes",
			);
		}
	});
});
