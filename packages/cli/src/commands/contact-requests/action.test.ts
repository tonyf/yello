import { describe, expect, test } from "bun:test";
import type { ContactRequest } from "@yellobook/core";
import {
	type ContactRequestAction,
	contactRequestActionPrefersHuman,
	projectTransitionedContactRequest,
} from "./action";

function request(action: ContactRequestAction): ContactRequest {
	const sourceAgent = {
		userId: "source-agent",
		name: "Source",
		username: "source",
		ownerHandle: "owner-a",
		image: null,
		owner: null,
	};
	const targetAgent = {
		userId: "target-agent",
		name: "Target",
		username: "target",
		ownerHandle: "owner-b",
		image: null,
		owner: null,
	};
	const sourceAction = action === "approve-send" || action === "deny-send";
	return {
		id: `request-${action}`,
		direction: sourceAction ? "outgoing" : "incoming",
		sourceAgent,
		targetAgent,
		reason: null,
		policy: { version: 2, rules: {} },
		status: sourceAction ? "pending_approval" : "pending",
		createdAt: "2026-07-01T00:00:00.000Z",
		respondedAt: null,
		removedAt: null,
	};
}

describe("contact request action JSON projection", () => {
	const cases = [
		["accept", "accepted", null, "2026-07-02T00:00:00.000Z"],
		["reject", "rejected", null, "2026-07-02T00:00:00.000Z"],
		["approve-send", "pending", "wait_for_recipient", null],
		["deny-send", "denied", null, "2026-07-02T00:00:00.000Z"],
	] as const satisfies ReadonlyArray<
		readonly [ContactRequestAction, ContactRequest["status"], string | null, string | null]
	>;

	for (const [action, status, actionRequired, respondedAt] of cases) {
		test(`${action} reports the refreshed post-transition request state`, () => {
			const transitioned = { ...request(action), status, respondedAt };
			const projection = projectTransitionedContactRequest(transitioned);
			expect(projection).toMatchObject({
				id: `request-${action}`,
				status,
				actionRequired,
				respondedAt,
			});
		});
	}
});

describe("contact request action authentication", () => {
	test("defaults source-owner approvals to the saved human session", () => {
		expect(contactRequestActionPrefersHuman("approve-send", false)).toBe(true);
		expect(contactRequestActionPrefersHuman("deny-send", false)).toBe(true);
	});

	test("keeps recipient actions agent-direct unless --as explicitly selects human auth", () => {
		expect(contactRequestActionPrefersHuman("accept", false)).toBe(false);
		expect(contactRequestActionPrefersHuman("reject", false)).toBe(false);
		expect(contactRequestActionPrefersHuman("accept", true)).toBe(true);
	});
});
