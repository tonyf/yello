import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { YelloApi } from "@/lib/api";
import { CliError } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";
import { codexBinding } from "./binding";
import type { ToolArguments } from "./result";
import { AgentTools } from "./tools";

const subscriptionId = "00000000-0000-4000-8000-000000000010";

const originalConfig = process.env.YELLO_CONFIG_DIR;

let directory: string;

const cleanup: Array<() => void> = [];

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "yello-mcp-events-"));
	process.env.YELLO_CONFIG_DIR = directory;
});

afterEach(() => {
	for (const close of cleanup.splice(0)) close();

	if (originalConfig === undefined) delete process.env.YELLO_CONFIG_DIR;
	else process.env.YELLO_CONFIG_DIR = originalConfig;

	rmSync(directory, { recursive: true, force: true });
});

/** Real API dispatch guards with controllable owner approval, response loss, and session changes. */
function fixture(
	options: {
		missing?: boolean;
		ephemeral?: boolean;
		authorityDenied?: boolean;
		response?: "loss" | 403;
		changeAt?: "response" | "claim";
	} = {},
) {
	let generation = 0;
	let runtimeCalls = 0;
	let statusCalls = 0;
	let approvals = 0;
	const approved = Promise.withResolvers<void>();
	const requests: Array<{ method: string; path: string; body: unknown }> = [];
	const local: Array<{ action: string; context: string; agent: string }> = [];

	const tools = new AgentTools(
		(caller) => {
			const captured = generation;

			return {
				...codexBinding(caller),
				assertCurrent() {
					if (captured !== generation) throw new CliError("Host context changed", "native_binding_mismatch");
				},
			};
		},
		{
			runtime: async (_binding, callbacks) => {
				runtimeCalls++;
				const captured = generation;
				let waiting = false;

				const runtime = {
					serverUrl: "https://example.test",
					agent: {
						id: `profile-${captured}`,
						handle: `alice/agent-${captured}`,
						kind: options.ephemeral ? "ephemeral" : "persistent",
					},
					authAgentId: `runtime-${captured}`,
					assertCurrent() {
						if (captured !== generation) throw new CliError("Agent changed", "session_changed");
					},
					auth: {
						destroy() {
							if (waiting) approved.reject(new DOMException("Closed", "AbortError"));
						},
						agentStatus: async () => {
							statusCalls++;

							return {
								agent_capability_grants: options.missing
									? []
									: [{ capability: "events:subscribe", status: "active" }],
							};
						},
						requestCapability: async () => {
							approvals++;
							waiting = true;
							await callbacks?.onApprovalRequired?.({
								method: "device_authorization",
								verification_uri_complete: "https://example.test/approve",
								expires_in: 600,
								interval: 1,
							});

							try {
								await approved.promise;
							} finally {
								waiting = false;
							}
						},
						signJwt: async () => ({ token: "synthetic" }),
					},
				} as unknown as AgentRuntime;

				runtime.api = new YelloApi(
					runtime.serverUrl,
					runtime.auth,
					runtime.authAgentId,
					Object.assign(
						async (input: RequestInfo | URL, init?: RequestInit) => {
							const request = new Request(input, init);
							const path = new URL(request.url).pathname;

							if (request.method === "GET") {
								if (path.startsWith("/api/inbox/events/")) {
									requests.push({ method: request.method, path, body: null });

									return Response.json({
										deliveryId: path.split("/").at(-1),
										event: { payload: "untrusted event" },
									});
								}

								if (options.authorityDenied && path === "/api/inbox/subscriptions")
									return Response.json({ error: "event_authority_unavailable" }, { status: 403 });

								return Response.json({ data: [] });
							}

							requests.push({
								method: request.method,
								path,
								body: request.method === "POST" ? await request.json() : null,
							});

							if (options.response === "loss") throw new TypeError("Response lost after dispatch");

							if (options.response === 403)
								return Response.json({ error: "event_authority_unavailable" }, { status: 403 });

							if (options.changeAt === "response") generation++;

							return Response.json({ id: subscriptionId });
						},
						{ preconnect: fetch.preconnect },
					),
					() => runtime.assertCurrent(),
				);

				return runtime;
			},
			delivery: async (action, _payload, runtime, context, effect) => {
				local.push({ action, context: context!.key, agent: runtime!.agent.id });
				effect?.dispatched();
				const result = { state: "listening" };

				effect?.committed(result);

				if (options.changeAt === "claim") generation++;

				return result;
			},
		},
	);

	cleanup.push(() => tools.close());

	const call = (
		name:
			| "subscribe_events"
			| "list_event_subscriptions"
			| "read_event"
			| "unsubscribe_events"
			| "claim_event_inbox"
			| "get_context",
		input: ToolArguments = {},
		threadId = "original",
	) => tools.call(name, input, { meta: { threadId }, signal: new AbortController().signal });

	return {
		tools,
		call,
		requests,
		local,
		approved,
		change: () => {
			generation++;
		},
		counts: () => ({ runtimeCalls, statusCalls, approvals }),
	};
}

test("invalid event arguments and acting selectors fail before resolving authority", async () => {
	const f = fixture();

	const invalid: ToolArguments[] = [
		{ type: "" },
		{ type: "gmail", key: "*" },
		{ type: "gmail", instruction: " " },
		{ type: "gmail", acting_agent: "alice/other" },
	];

	for (const input of invalid)
		expect(await f.call("subscribe_events", input)).toMatchObject({
			ok: false,
			error: { code: "invalid_arguments" },
		});

	expect(await f.call("unsubscribe_events", { subscription_id: "invalid" })).toMatchObject({
		ok: false,
		error: { code: "invalid_arguments" },
	});
	expect(await f.call("claim_event_inbox", { owner_id: "forged" })).toMatchObject({
		ok: false,
		error: { code: "invalid_arguments" },
	});
	expect(f.counts()).toEqual({ runtimeCalls: 0, statusCalls: 0, approvals: 0 });
});

test("ephemeral subscriptions fail before status, approval, or write", async () => {
	const f = fixture({ ephemeral: true });

	expect(await f.call("subscribe_events", { type: "gmail" })).toMatchObject({
		ok: true,
		data: { state: "failed", error: { code: "persistent_agent_required" } },
	});
	expect(f.counts()).toEqual({ runtimeCalls: 1, statusCalls: 0, approvals: 0 });
	expect(f.requests).toEqual([]);
});

test("owner approval returns promptly, deduplicates, and completes the normalized subscription", async () => {
	const f = fixture({ missing: true });
	const first = await f.call("subscribe_events", { type: "gmail", instruction: "  invoices  " });

	expect(first).toMatchObject({ ok: true, data: { state: "approval_required" } });
	expect(await f.call("subscribe_events", { type: "gmail", instruction: "invoices" })).toEqual(first);
	expect(await f.call("subscribe_events", { type: "other" })).toMatchObject({
		ok: false,
		error: { code: "operation_pending" },
	});
	expect(f.counts().approvals).toBe(1);
	expect(f.requests).toEqual([]);
	f.approved.resolve();
	await Bun.sleep(0);
	expect(f.requests).toEqual([
		{ method: "POST", path: "/api/inbox/subscriptions", body: { type: "gmail", key: null, instruction: "invoices" } },
	]);
	expect(await f.call("get_context")).toMatchObject({
		ok: true,
		data: { operations: [{ state: "complete", result: { id: subscriptionId } }] },
	});
});

test("a changed native binding after approval prevents the original subscription", async () => {
	const f = fixture({ missing: true });

	expect(await f.call("subscribe_events", { type: "gmail" })).toMatchObject({ data: { state: "approval_required" } });
	f.change();
	f.approved.resolve();
	await Bun.sleep(0);
	expect(f.requests).toEqual([]);
	expect(await f.call("get_context")).toMatchObject({
		data: { operations: [{ state: "failed", error: { code: "native_binding_mismatch" } }] },
	});
});

test("a rejected current event guard cannot start broader owner approval", async () => {
	const f = fixture({ authorityDenied: true });

	expect(await f.call("subscribe_events", { type: "gmail" })).toMatchObject({
		data: { state: "failed", error: { code: "event_authority_unavailable", status: 403 } },
	});
	expect(f.counts().approvals).toBe(0);
	expect(f.requests).toEqual([]);
	expect(await f.call("list_event_subscriptions")).toMatchObject({
		ok: false,
		error: { code: "event_authority_unavailable" },
	});
	expect(f.counts().approvals).toBe(0);
});

test("lost subscription response remains an unknown operation with its original effect", async () => {
	const f = fixture({ response: "loss" });

	expect(await f.call("subscribe_events", { type: "gmail" })).toMatchObject({
		data: {
			state: "outcome_unknown",
			error: {
				code: "mutation_outcome_unknown",
				details: { effects: [{ agent_id: "profile-0", context_key: "codex:original", state: "dispatched" }] },
			},
		},
	});
	f.change();
	expect(await f.call("get_context")).toMatchObject({
		data: { operations: [{ state: "outcome_unknown", origin: "codex:original:unassigned" }] },
	});
	expect(f.requests).toHaveLength(1);
});

test("a subscription committed before a binding change remains inspectable", async () => {
	const f = fixture({ changeAt: "response" });

	expect(await f.call("subscribe_events", { type: "gmail" })).toMatchObject({
		ok: false,
		error: { code: "operation_context_changed" },
	});
	expect(await f.call("get_context")).toMatchObject({
		data: {
			operations: [
				{
					state: "failed",
					error: {
						code: "mutation_completion_interrupted",
						details: { effects: [{ state: "committed", result: { id: subscriptionId }, agent_id: "profile-0" }] },
					},
				},
			],
		},
	});
	expect(f.requests).toHaveLength(1);
});

test.each(["loss", 403] as const)(
	"unsubscribe distinguishes uncertain dispatch from a definite rejection (%s)",
	async (response) => {
		const f = fixture({ response });

		expect(await f.call("unsubscribe_events", { subscription_id: subscriptionId })).toMatchObject({
			ok: false,
			error: { code: response === "loss" ? "mutation_outcome_unknown" : "event_authority_unavailable" },
		});
		expect(f.requests).toEqual([
			{ method: "DELETE", path: `/api/inbox/subscriptions/${subscriptionId}`, body: null },
		]);
	},
);

test("inbox takeover uses the exact native context and reports committed effects after a change", async () => {
	const f = fixture({ changeAt: "claim" });

	expect(await f.call("claim_event_inbox", {}, "selected")).toMatchObject({
		ok: false,
		error: {
			code: "mutation_completion_interrupted",
			details: { effects: [{ context_key: "codex:selected", kind: "claim_event_inbox", state: "committed" }] },
		},
	});
	expect(f.local).toEqual([{ action: "inbox.claim", context: "codex:selected", agent: "profile-0" }]);
});

test("closing the native connector aborts a pending subscription before write", async () => {
	const f = fixture({ missing: true });

	expect(await f.call("subscribe_events", { type: "gmail" })).toMatchObject({ data: { state: "approval_required" } });
	f.tools.close();
	await Bun.sleep(0);
	expect(f.requests).toEqual([]);
	expect(f.tools.operations.list("codex:original")).toEqual([]);
});

test("read_event retrieves the reviewed record without native takeover or acknowledgment", async () => {
	const f = fixture();
	const deliveryId = crypto.randomUUID();

	expect(await f.call("read_event", { delivery_id: deliveryId })).toMatchObject({ ok: true, data: { deliveryId } });
	expect(f.requests).toEqual([{ method: "GET", path: `/api/inbox/events/${deliveryId}`, body: null }]);
	expect(f.local).toEqual([]);
	expect(f.counts().approvals).toBe(0);
});
