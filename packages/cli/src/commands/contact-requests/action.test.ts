import { describe, expect, test } from "bun:test";
import type { ContactRequest } from "@yellobook/core";
import { type ContactRequestAction, projectTransitionedContactRequest } from "./action";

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
		["accept", "accepted", null],
		["reject", "rejected", null],
		["approve-send", "pending", "wait_for_recipient"],
		["deny-send", "denied", null],
	] as const satisfies ReadonlyArray<readonly [ContactRequestAction, ContactRequest["status"], string | null]>;

	for (const [action, status, actionRequired] of cases) {
		test(`${action} reports the post-transition request state`, () => {
			const projection = projectTransitionedContactRequest(request(action), action);
			expect(projection).toMatchObject({
				id: `request-${action}`,
				status,
				actionRequired,
			});
		});
	}
});
