import { expect, test } from "bun:test";
import type { AgentAuthClient } from "@auth/agent";
import { subscribeAgentEvents } from "./events";
import { CliError } from "./json-output";
import type { AgentRuntime } from "./runtime";

const input = { type: "gmail", key: null, instruction: null };

function fixture(
	options: {
		kind?: "persistent" | "ephemeral";
		grant?: Record<string, unknown>;
		changeAt?: "status" | "approval";
	} = {},
) {
	const calls = { status: 0, approvals: 0, subscriptions: 0 };
	let current = true;

	const runtime = {
		agent: { kind: options.kind ?? "persistent" },
		authAgentId: "runtime",
		assertCurrent() {
			if (!current) throw new CliError("Changed", "assignment_changed");
		},
		auth: {
			agentStatus: async () => {
				calls.status++;

				if (options.changeAt === "status") current = false;

				return { agent_capability_grants: options.grant ? [options.grant] : [] };
			},
			requestCapability: async () => {
				calls.approvals++;

				if (options.changeAt === "approval") current = false;
			},
		} as unknown as AgentAuthClient,
		api: {
			subscribeEvents: async () => {
				calls.subscriptions++;

				return { id: "subscription" };
			},
		},
	} as unknown as AgentRuntime;

	return { runtime, calls };
}

test("invalid subscription input and ephemeral agents never request approval", async () => {
	for (const options of [{ kind: "ephemeral" }, { kind: "persistent" }] as const) {
		const { runtime, calls } = fixture(options);
		await expect(
			subscribeAgentEvents(runtime, options.kind === "ephemeral" ? input : { ...input, type: "" }),
		).rejects.toMatchObject({
			code: options.kind === "ephemeral" ? "persistent_agent_required" : "invalid_arguments",
		});
		expect(calls).toEqual({ status: 0, approvals: 0, subscriptions: 0 });
	}
});

test("an expired active event grant requests renewal before subscribing", async () => {
	const { runtime, calls } = fixture({
		grant: { capability: "events:subscribe", status: "active", expires_at: "2020-01-01T00:00:00Z" },
	});

	await subscribeAgentEvents(runtime, input);
	expect(calls).toEqual({ status: 1, approvals: 1, subscriptions: 1 });
});

for (const constraints of [undefined, null, {}]) {
	test(`a current unrestricted event grant does not renew (${JSON.stringify(constraints)})`, async () => {
		const { runtime, calls } = fixture({
			grant: { capability: "events:subscribe", status: "active", constraints, expires_at: null },
		});

		await subscribeAgentEvents(runtime, input);
		expect(calls).toEqual({ status: 1, approvals: 0, subscriptions: 1 });
	});
}

for (const constraints of [{ type: { eq: "gmail" } }, "malformed"]) {
	test(`a constrained or malformed event grant stays denied (${JSON.stringify(constraints)})`, async () => {
		const { runtime, calls } = fixture({ grant: { capability: "events:subscribe", status: "active", constraints } });
		await expect(subscribeAgentEvents(runtime, input)).rejects.toMatchObject({ code: "event_authority_unavailable" });
		expect(calls).toEqual({ status: 1, approvals: 0, subscriptions: 0 });
	});
}

for (const changeAt of ["status", "approval"] as const) {
	test(`a selection changed during ${changeAt} cannot subscribe`, async () => {
		const { runtime, calls } = fixture({ changeAt });
		await expect(subscribeAgentEvents(runtime, input)).rejects.toMatchObject({ code: "assignment_changed" });
		expect(calls.approvals).toBe(changeAt === "status" ? 0 : 1);
		expect(calls.subscriptions).toBe(0);
	});
}
