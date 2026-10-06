import { expect, spyOn, test } from "bun:test";
import type { AgentAuthClient } from "@auth/agent";
import { subscribeAgentEvents } from "./events";
import { CliError } from "./json-output";
import type { AgentRuntime } from "./runtime";

const input = { type: "gmail", key: null, instruction: null };

function fixture(
	options: {
		kind?: "persistent" | "ephemeral";
		grants?: Record<string, unknown>[];
		authorityError?: Error;
		changeAt?: "status" | "authority" | "approval";
	} = {},
) {
	const calls = { status: 0, authority: 0, approvals: 0, subscriptions: 0 };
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

				return { agent_capability_grants: options.grants ?? [] };
			},
			requestCapability: async () => {
				calls.approvals++;

				if (options.changeAt === "approval") current = false;
			},
		} as unknown as AgentAuthClient,
		api: {
			eventSubscriptions: async () => {
				calls.authority++;

				if (options.changeAt === "authority") current = false;

				if (options.authorityError) throw options.authorityError;

				return { data: [] };
			},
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
		expect(calls).toEqual({ status: 0, authority: 0, approvals: 0, subscriptions: 0 });
	}
});

test("missing or server-filtered expired event grants request renewal", async () => {
	const { runtime, calls } = fixture();

	await subscribeAgentEvents(runtime, input);
	expect(calls).toEqual({ status: 1, authority: 0, approvals: 1, subscriptions: 1 });
});

test("an ahead client clock defers a server-active constrained summary to the fresh guard", async () => {
	const now = Date.now();
	const clock = spyOn(Date, "now").mockReturnValue(now + 120_000);

	const { runtime, calls } = fixture({
		grants: [
			{
				capability: "events:subscribe",
				status: "active",
				expires_at: new Date(now + 60_000).toISOString(),
				constraints: { type: { eq: "gmail" } },
			},
		],
		authorityError: new CliError("Denied", "event_authority_unavailable", 403),
	});

	try {
		await expect(subscribeAgentEvents(runtime, input)).rejects.toMatchObject({ code: "event_authority_unavailable" });
		expect(calls).toEqual({ status: 1, authority: 1, approvals: 0, subscriptions: 0 });
	} finally {
		clock.mockRestore();
	}
});

for (const constraints of [undefined, null, {}, { type: { eq: "gmail" } }, "malformed"]) {
	test(`a current summary defers to server authority (${JSON.stringify(constraints)})`, async () => {
		const { runtime, calls } = fixture({
			grants: [{ capability: "events:subscribe", status: "active", constraints, expires_at: null }],
		});

		await subscribeAgentEvents(runtime, input);
		expect(calls).toEqual({ status: 1, authority: 1, approvals: 0, subscriptions: 1 });
	});
}

for (const code of ["event_authority_unavailable", "runtime_changed", "http_503"]) {
	test(`a rejected fresh authority check cannot widen or subscribe (${code})`, async () => {
		const { runtime, calls } = fixture({
			grants: [{ capability: "events:subscribe", status: "active", constraints: { type: { eq: "gmail" } } }],
			authorityError: new CliError("Denied", code, code === "http_503" ? 503 : 403),
		});

		await expect(subscribeAgentEvents(runtime, input)).rejects.toMatchObject({ code });
		expect(calls).toEqual({ status: 1, authority: 1, approvals: 0, subscriptions: 0 });
	});
}

for (const reversed of [false, true]) {
	test(`duplicate grant summary ordering cannot change authorization (${reversed})`, async () => {
		const grants = [
			{ capability: "events:subscribe", status: "active", constraints: { type: { eq: "gmail" } } },
			{ capability: "events:subscribe", status: "active", constraints: null },
		];

		const { runtime, calls } = fixture({ grants: reversed ? [...grants].reverse() : grants });
		await subscribeAgentEvents(runtime, input);
		expect(calls).toEqual({ status: 1, authority: 1, approvals: 0, subscriptions: 1 });
	});
}

for (const changeAt of ["status", "authority", "approval"] as const) {
	test(`a selection changed during ${changeAt} cannot subscribe`, async () => {
		const { runtime, calls } = fixture({
			changeAt,
			grants: changeAt === "authority" ? [{ capability: "events:subscribe", status: "active" }] : [],
		});

		await expect(subscribeAgentEvents(runtime, input)).rejects.toMatchObject({ code: "assignment_changed" });
		expect(calls.approvals).toBe(changeAt === "approval" ? 1 : 0);
		expect(calls.subscriptions).toBe(0);
	});
}
