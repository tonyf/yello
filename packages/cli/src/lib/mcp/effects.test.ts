import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { sharingDirectory } from "@/lib/agent-sharing";
import { FileAgentStorage } from "@/lib/agent-storage";
import { YelloApi } from "@/lib/api";
import { readDirectorySharing } from "@/lib/directory-sharing";
import { CliError } from "@/lib/json-output";
import { stateFile } from "@/lib/paths";
import type { AgentRuntime } from "@/lib/runtime";
import { FileStateStorage } from "@/lib/state-storage";
import { codexBinding } from "./binding";
import type { ToolName } from "./contract";
import type { ToolArguments } from "./result";
import { AgentTools } from "./tools";

const originalConfig = process.env.YELLO_CONFIG_DIR;

const serverUrl = "https://example.test";

const chatId = "00000000-0000-4000-8000-000000000001";

let directory: string;

const cleanup: Array<() => void> = [];

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "yello-effects-"));
	process.env.YELLO_CONFIG_DIR = directory;
});

afterEach(() => {
	for (const close of cleanup.splice(0)) close();

	if (originalConfig === undefined) delete process.env.YELLO_CONFIG_DIR;
	else process.env.YELLO_CONFIG_DIR = originalConfig;
	rmSync(directory, { recursive: true, force: true });
});

function fixture(
	mode:
		| "response"
		| "call"
		| "signing"
		| "loss"
		| "reject"
		| "local"
		| "send-rejected"
		| "recover-response"
		| "recover-malformed",
) {
	let stale = false;
	let writes = 0;

	const runtime = {
		serverUrl,
		agent: { id: "original", handle: "alice/original", kind: "persistent", organizationId: null },
		authAgentId: "auth-original",
		assertCurrent() {
			if (stale) throw new CliError("Changed", "session_changed");
		},
		auth: {
			destroy() {
				if (mode === "call") stale = true;
			},
			signJwt: async () => {
				if (mode === "signing") stale = true;

				return { token: "fixture" };
			},
		},
	} as unknown as AgentRuntime;

	runtime.api = new YelloApi(
		serverUrl,
		runtime.auth,
		runtime.authAgentId,
		Object.assign(
			async (_input: RequestInfo | URL, init?: RequestInit) => {
				if (init?.method === "GET") return Response.json({ agent: { agentId: "peer" } });
				writes++;

				if (mode === "response") stale = true;

				if (mode === "loss") throw new TypeError("Response lost");

				if (mode === "reject") return Response.json({ error: "denied", message: "Denied" }, { status: 403 });

				return Response.json({ id: chatId, description: "updated" });
			},
			{ preconnect: fetch.preconnect },
		),
		() => runtime.assertCurrent(),
	);
	const assertBinding = runtime.assertCurrent;

	const tools = new AgentTools((caller) => ({ ...codexBinding(caller), assertCurrent: assertBinding }), {
		runtime: async () => runtime,
		delivery: async (_name, _input, _runtime, _context, effect) => {
			if (mode === "send-rejected") throw new CliError("Not published", "sharing_required", 403);
			effect?.dispatched();

			if (mode === "recover-malformed") z.object({ error: z.string() }).parse({ error: 1 });
			effect?.committed({ recovered: true });
			stale = true;

			if (mode === "recover-response")
				throw new CliError(
					"The coordinator completed this write before the session binding changed.",
					"delivery_outcome_unknown",
					undefined,
					{ cause: "session_changed" },
				);

			return { recovered: true };
		},
	});

	cleanup.push(() => tools.close());

	return {
		runtime,
		tools,
		writes: () => writes,
		call: (name: ToolName, input: ToolArguments) =>
			tools.call(name, input, { signal: new AbortController().signal, meta: { threadId: "original" } }),
	};
}

for (const [name, input] of [
	["set_context", { description: "updated" }],
	["propose_connection", { username: "bob", reason: "collaborate" }],
] as const) {
	test.each(["response", "call", "loss"] as const)(`${name} retains original effects after %s`, async (mode) => {
		const f = fixture(mode);
		expect(await f.call(name, input)).toMatchObject({
			ok: false,
			error: {
				code: mode === "loss" ? "mutation_outcome_unknown" : "mutation_completion_interrupted",
				details: {
					effects: [
						{
							kind: name,
							context_key: "codex:original",
							agent_id: "original",
							requested: input,
							state: mode === "loss" ? "dispatched" : "committed",
						},
					],
				},
			},
		});
		expect(f.writes()).toBe(1);
	});
	test.each(["signing", "reject"] as const)(`${name} preserves definite %s failure`, async (mode) => {
		const f = fixture(mode);
		expect(await f.call(name, input)).toMatchObject({
			ok: false,
			error: { code: mode === "signing" ? "session_changed" : "denied" },
		});
		expect(f.writes()).toBe(mode === "signing" ? 0 : 1);
	});
}

test("a created chat remains visible when the subsequent message is rejected", async () => {
	const f = fixture("send-rejected");
	expect(
		await f.call("send_message", {
			peer_handle: "bob/peer",
			content: "hello",
			request_id: "00000000-0000-4000-8000-000000000009",
		}),
	).toMatchObject({
		ok: false,
		error: {
			code: "mutation_completion_interrupted",
			details: {
				effects: [
					{
						kind: "create_chat",
						state: "committed",
						requested: { peer_handle: "bob/peer", request_id: "00000000-0000-4000-8000-000000000009" },
						result: { id: chatId },
					},
				],
				cause: { code: "sharing_required" },
			},
		},
	});
});

test("an interrupted inbox ACK retains its full receipt selector", async () => {
	const f = fixture("local");
	expect(await f.call("acknowledge_batch", { inbox: true, batch: "events-1", receipt: "receipt-1" })).toMatchObject({
		ok: false,
		error: { code: "delivery_outcome_unknown", details: { inbox: true, batch: "events-1", receipt: "receipt-1" } },
	});
});

test("saved delivery preference survives a stale completion after refresh", async () => {
	const f = fixture("call");
	new FileStateStorage(stateFile()).update((state) => {
		state.agent.assignments["codex:original"] = {
			contextKey: "codex:original",
			serverUrl,
			identityId: "original",
			runtimeId: "auth-original",
			handle: "alice/original",
			revision: "rev-one",
		};

		return state;
	});
	// Real refresh fails without a native attachment. The saved preference still survives the final guard.
	expect(await f.call("configure_delivery", { action: "all" })).toMatchObject({
		ok: false,
		error: {
			code: "mutation_completion_interrupted",
			details: {
				effects: [
					{
						kind: "configure_delivery",
						state: "committed",
						result: { selection: { mode: "all" }, paused: false },
					},
				],
			},
		},
	});
});

test.each(["local", "recover-response"] as const)(
	"reviewed recovery retains selectors and its completed result (%s)",
	async (mode) => {
		const f = fixture(mode);
		const input = { chat_id: chatId, reviewed_owner: "unowned", reviewed_tail: "0" };
		expect(await f.call("recover_delivery", input)).toMatchObject({
			ok: false,
			error: {
				code: "mutation_completion_interrupted",
				details: { effects: [{ kind: "recover_delivery", requested: input, result: { recovered: true } }] },
			},
		});
	},
);

test("manually selected sessions use only their own host-observed folder and retain a saved default", async () => {
	const f = fixture("call");
	const storage = new FileAgentStorage();
	storage.setSessionDirectory("codex:original", serverUrl, realpathSync(directory));
	expect(storage.getStartup("codex:original")).toBeNull();
	expect(() => sharingDirectory(f.runtime, { key: "codex:other", harness: "codex", sessionId: "other" })).toThrow(
		"no verified working folder",
	);
	expect(() =>
		sharingDirectory(
			{ ...f.runtime, serverUrl: "https://other.test" },
			{ key: "codex:original", harness: "codex", sessionId: "original" },
		),
	).toThrow("no verified working folder");
	expect(await f.call("save_sharing_default", { visibility: "private" })).toMatchObject({
		ok: false,
		error: {
			code: "mutation_completion_interrupted",
			details: {
				effects: [
					{
						kind: "save_sharing_default",
						state: "committed",
						result: { path: realpathSync(directory), sharing: { visibility: "private" } },
					},
				],
			},
		},
	});
	expect(readDirectorySharing(directory).sharing?.visibility).toBe("private");
});

test("a malformed recovery response after dispatch retains uncertainty instead of blaming tool input", async () => {
	const f = fixture("recover-malformed");
	const input = { chat_id: chatId, reviewed_owner: "unowned", reviewed_tail: "0" };
	expect(await f.call("recover_delivery", input)).toMatchObject({
		ok: false,
		error: {
			code: "mutation_outcome_unknown",
			details: { effects: [{ kind: "recover_delivery", state: "dispatched", requested: input }] },
		},
	});
});
