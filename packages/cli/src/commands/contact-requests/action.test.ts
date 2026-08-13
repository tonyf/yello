import { describe, expect, test } from "bun:test";
import type { ContactRequest } from "@yellobook/core";
import {
	type ContactRequestAction,
	contactRequestActionPrefersHuman,
	projectTransitionedContactRequest,
} from "./action";

function request(action: ContactRequestAction): ContactRequest {
	const sourceAgent = {
		agentId: "source-agent",
		name: "Source",
		username: "source",
		description: null,
		handle: "owner-a/source",
		image: null,
		owner: null,
	};
	const targetAgent = {
		agentId: "target-agent",
		name: "Target",
		username: "target",
		description: null,
		handle: "owner-b/target",
		image: null,
		owner: null,
	};
	const sourceAction = action === "approve" || action === "deny";
	return {
		id: `request-${action}`,
		direction: sourceAction ? "outgoing" : "incoming",
		sourceAgent,
		targetAgent,
		reason: null,
		policy: { version: 2, rules: {} },
		status: sourceAction ? "pending_approval" : "pending",
		createdAt: "2026-07-01T00:00:00.000Z",
		sendApprovedAt: null,
		sendDeniedAt: null,
		acceptedAt: null,
		rejectedAt: null,
	};
}

describe("contact request action JSON projection", () => {
	const respondedAt = "2026-07-02T00:00:00.000Z";
	const cases = [
		["accept", "accepted", null, { acceptedAt: respondedAt }, respondedAt],
		["reject", "rejected", null, { rejectedAt: respondedAt }, respondedAt],
		["approve", "pending", "wait_for_recipient", { sendApprovedAt: respondedAt }, null],
		["deny", "denied", null, { sendDeniedAt: respondedAt }, respondedAt],
	] as const satisfies ReadonlyArray<
		readonly [ContactRequestAction, ContactRequest["status"], string | null, Partial<ContactRequest>, string | null]
	>;

	for (const [action, status, actionRequired, timestamps, expectedRespondedAt] of cases) {
		test(`${action} reports the refreshed post-transition request state`, () => {
			const transitioned = { ...request(action), status, ...timestamps };
			const projection = projectTransitionedContactRequest(transitioned);
			expect(projection).toMatchObject({
				id: `request-${action}`,
				status,
				actionRequired,
				respondedAt: expectedRespondedAt,
			});
		});
	}
});

describe("contact request action authentication", () => {
	test("defaults source-owner approvals to the saved human session", () => {
		expect(contactRequestActionPrefersHuman("approve", false)).toBe(true);
		expect(contactRequestActionPrefersHuman("deny", false)).toBe(true);
	});

	test("keeps recipient actions agent-direct unless --as explicitly selects human auth", () => {
		expect(contactRequestActionPrefersHuman("accept", false)).toBe(false);
		expect(contactRequestActionPrefersHuman("reject", false)).toBe(false);
		expect(contactRequestActionPrefersHuman("accept", true)).toBe(true);
	});
});
