import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { YelloApi } from "@/lib/api";
import { CliError } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";
import { codexBinding } from "./binding";
import { AgentTools } from "./tools";

const originalConfig = process.env.YELLO_CONFIG_DIR;

let directory: string;

const cleanup: Array<() => void> = [];

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "yello-mcp-visibility-"));
	process.env.YELLO_CONFIG_DIR = directory;
});

afterEach(() => {
	for (const close of cleanup.splice(0)) close();

	if (originalConfig === undefined) delete process.env.YELLO_CONFIG_DIR;
	else process.env.YELLO_CONFIG_DIR = originalConfig;
	rmSync(directory, { recursive: true, force: true });
});

function deferred() {
	let resolve = () => {};

	const promise = new Promise<void>((done) => {
		resolve = done;
	});

	return { promise, resolve };
}

/** Real API dispatch/signing guards, with a controllable approval and HTTP response. */
function fixture(
	options: {
		background?: boolean;
		native?: boolean;
		staleAt?: "signing" | "response" | "runtime" | "call";
		response?: "loss" | 403 | 500;
	} = {},
) {
	let generation = 0;
	let reader = "connector-one";
	let requests = 0;
	let runtimeCalls = 0;
	const approved = deferred();
	const dispatched = deferred();
	const respond = deferred();

	const tools = new AgentTools(
		(caller) => {
			if (!options.native) return codexBinding(caller);
			const captured = generation;

			return {
				context: { key: `claude:session-${captured}`, harness: "claude", sessionId: `session-${captured}` },
				operationReader: reader,
				assertCurrent() {
					if (captured !== generation) throw new CliError("Host changed", "native_binding_mismatch");
				},
			};
		},
		{
			runtime: async (_binding, callbacks) => {
				runtimeCalls++;
				const captured = generation;
				let responded = false;
				let completionChecks = 0;

				const runtime = {
					serverUrl: "https://example.test",
					agent: {
						id: `profile-${captured}`,
						handle: `alice/agent-${captured}`,
						kind: "ephemeral",
						organizationId: null,
					},
					authAgentId: `auth-${captured}`,
					assertCurrent() {
						if (responded && options.staleAt === "runtime" && ++completionChecks === 2) generation++;

						if (captured !== generation) throw new CliError("Selection changed", "session_changed");
					},
					auth: {
						destroy() {
							if (responded && options.staleAt === "call") generation++;
						},
						agentStatus: async () => ({
							agent_capability_grants: options.background
								? []
								: [
										{ capability: "profile:update", status: "active" },
										{ capability: "profile:publish", status: "active" },
									],
						}),
						requestCapability: async () => {
							await callbacks?.onApprovalRequired?.({
								method: "device_authorization",
								verification_uri_complete: "https://example.test/approve",
								expires_in: 600,
								interval: 1,
							});
							await approved.promise;
						},
						signJwt: async () => {
							if (options.staleAt === "signing") generation++;

							return { token: "test-token" };
						},
					},
				} as unknown as AgentRuntime;

				runtime.api = new YelloApi(
					runtime.serverUrl,
					runtime.auth,
					runtime.authAgentId,
					Object.assign(
						async (_input: RequestInfo | URL, init?: RequestInit) => {
							if (init?.method !== "PUT") throw new Error("Context remote section is not used by this fixture");
							requests++;
							dispatched.resolve();

							if (options.background) await respond.promise;

							if (options.response === "loss") throw new TypeError("Response lost after commit");

							if (typeof options.response === "number")
								return Response.json({ error: "rejected", message: "Rejected" }, { status: options.response });
							responded = true;

							if (options.staleAt === "response") generation++;

							return Response.json({ id: runtime.agent.id, visibility: "public", organizationId: null });
						},
						{ preconnect: fetch.preconnect },
					),
					() => runtime.assertCurrent(),
				);

				return runtime;
			},
			delivery: async () => {
				throw new Error("Not used");
			},
		},
	);

	cleanup.push(() => tools.close());

	const call = (
		name: "set_visibility" | "save_sharing_default" | "get_context",
		input: Record<string, string | null> = {},
		threadId = "original",
	) => tools.call(name, input, { signal: new AbortController().signal, meta: { threadId } });

	return {
		tools,
		call,
		approved,
		dispatched,
		respond,
		change: () => {
			generation++;
		},
		changeReader: () => {
			reader = "connector-two";
		},
		requests: () => requests,
		runtimeCalls: () => runtimeCalls,
	};
}

const affected = {
	server_url: "https://example.test",
	agent_id: "profile-0",
	handle: "alice/agent-0",
	requested: { visibility: "public" },
};

test.each([undefined, null])(
	"organization visibility requires an explicit organization before auth (%s)",
	async (organizationId) => {
		const f = fixture();

		for (const name of ["set_visibility", "save_sharing_default"] as const) {
			const input: Record<string, string | null> =
				organizationId === undefined
					? { visibility: "organization" }
					: { visibility: "organization", organization_id: organizationId };

			expect(await f.call(name, input)).toMatchObject({ ok: false, error: { code: "invalid_arguments" } });
		}

		expect(f.runtimeCalls()).toBe(0);
	},
);

test("switching selection while approving stops the PUT and keeps the failed outcome readable", async () => {
	const f = fixture({ background: true });
	expect(await f.call("set_visibility", { visibility: "public" })).toMatchObject({
		ok: true,
		data: { state: "approval_required" },
	});
	f.change();
	f.approved.resolve();
	await Bun.sleep(0);
	expect(f.requests()).toBe(0);
	expect(await f.call("get_context")).toMatchObject({
		ok: true,
		data: {
			operations: [{ state: "failed", origin: "codex:original:unassigned", error: { code: "session_changed" } }],
		},
	});
});

test.each([false, true])(
	"post-dispatch visibility survives a selection or native clear (native: %s)",
	async (native) => {
		const f = fixture({ background: true, native });
		const first = await f.call("set_visibility", { visibility: "public" });
		expect(first).toMatchObject({ ok: true, data: { state: "approval_required" } });
		f.approved.resolve();
		await f.dispatched.promise;
		f.change();
		f.respond.resolve();
		await Bun.sleep(0);
		expect(f.requests()).toBe(1);
		expect(await f.call("get_context")).toMatchObject({
			ok: true,
			data: {
				operations: [
					{
						state: "outcome_unknown",
						kind: "set_visibility",
						origin: native ? "claude:session-0:unassigned" : "codex:original:unassigned",
						error: { code: "visibility_outcome_unknown", details: affected },
					},
				],
			},
		});

		if (native) f.changeReader();
		expect(await f.call("get_context", {}, "original-other")).toMatchObject({ ok: true, data: { operations: [] } });
	},
);

test.each(["response", "runtime"] as const)(
	"visibility %s completion guard retains original agent",
	async (staleAt) => {
		const f = fixture({ staleAt });
		expect(await f.call("set_visibility", { visibility: "public" })).toMatchObject({
			ok: true,
			data: { state: "outcome_unknown", error: { code: "visibility_outcome_unknown", details: affected } },
		});
		expect(f.requests()).toBe(1);
	},
);

test("a final native call guard returns the completed operation instead of hiding it", async () => {
	const f = fixture({ native: true, staleAt: "call" });
	expect(await f.call("set_visibility", { visibility: "public" })).toMatchObject({
		ok: false,
		error: {
			code: "operation_context_changed",
			details: { operation: { state: "complete", result: { receipt: affected } } },
		},
	});
	expect(await f.call("get_context")).toMatchObject({
		ok: true,
		data: { operations: [{ state: "complete", result: { receipt: affected } }] },
	});
});

test("selection changes during JWT signing remain definite and never dispatch", async () => {
	const f = fixture({ staleAt: "signing" });
	expect(await f.call("set_visibility", { visibility: "public" })).toMatchObject({
		ok: true,
		data: { state: "failed", error: { code: "session_changed" } },
	});
	expect(f.requests()).toBe(0);
});

test.each(["loss", 500, 403] as const)(
	"visibility response %s preserves uncertainty or definite rejection",
	async (response) => {
		const f = fixture({ response });
		expect(await f.call("set_visibility", { visibility: "public" })).toMatchObject({
			ok: true,
			data:
				response === 403
					? { state: "failed", error: { code: "rejected", status: 403 } }
					: { state: "outcome_unknown", error: { code: "visibility_outcome_unknown", details: affected } },
		});
		expect(f.requests()).toBe(1);
	},
);
