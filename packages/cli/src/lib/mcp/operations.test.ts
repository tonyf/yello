import { expect, test } from "bun:test";
import { AgentAuthSDKError, type ApprovalInfo } from "@auth/agent";
import { CliError } from "@/lib/json-output";
import { ToolOperations } from "./operations";

const approval: ApprovalInfo = {
	method: "device_authorization",
	verification_uri_complete: "https://example.com/approve",
	user_code: "TEST",
	expires_in: 600,
	interval: 1,
};

test("pending approvals return promptly, deduplicate retries, and isolate task revisions", async () => {
	const operations = new ToolOperations();
	let complete: (value: string) => void = () => {};

	let attempts = 0;

	const run = async (notify: (info: ApprovalInfo) => void) => {
		attempts++;
		notify(approval);

		return new Promise<string>((resolve) => {
			complete = resolve;
		});
	};

	try {
		const first = await operations.start("codex:a:1", "visibility", "public", run);
		expect(first.state).toBe("approval_required");
		expect((await operations.start("codex:a:1", "visibility", "public", run)).id).toBe(first.id);
		expect(attempts).toBe(1);
		expect(operations.list("codex:a:2")).toEqual([]);
		expect(operations.list("codex:b:1")).toEqual([]);
		await expect(operations.start("codex:a:1", "visibility", "private", run)).rejects.toMatchObject({
			code: "operation_pending",
		});
		complete("published");
		await Bun.sleep(0);
		expect(operations.list("codex:a:1")).toMatchObject([{ state: "complete", result: "published" }]);
		expect(first.state).toBe("approval_required");
	} finally {
		operations.close();
	}
});

test("closing a tool session cancels pending authorization without an unhandled rejection", async () => {
	const operations = new ToolOperations();
	let signal: AbortSignal | undefined;
	await operations.start("claude:a:1", "visibility", "public", async (notify, current) => {
		signal = current;
		notify(approval);
		await new Promise<void>((_resolve, reject) =>
			current.addEventListener("abort", () => reject(new DOMException("Closed", "AbortError")), { once: true }),
		);

		return null;
	});
	operations.close();
	expect(signal?.aborted).toBe(true);
	await Bun.sleep(0);
	expect(operations.list("claude:a:1")).toEqual([]);
});

test("completed results expire while pending approvals remain available", async () => {
	let now = 0;
	const operations = new ToolOperations(() => now);

	try {
		await operations.start("task", "setup", "f16", async () => ({ ready: true }));
		expect(operations.list("task")).toHaveLength(1);
		now = 15 * 60_000;
		expect(operations.list("task")).toEqual([]);
	} finally {
		operations.close();
	}
});

test.each(["agent_rejected", "approval_timeout", "agent_revoked", "client_destroyed"])(
	"approval operations preserve the SDK recovery reason %s",
	async (code) => {
		const operations = new ToolOperations();

		try {
			const result = await operations.start("task", "visibility", "public", async () => {
				throw new AgentAuthSDKError(code, "Authorization did not complete.");
			});

			expect(result).toMatchObject({ state: "failed", error: { code, message: "Authorization did not complete." } });
		} finally {
			operations.close();
		}
	},
);

test.each(["visibility_outcome_unknown", "mutation_outcome_unknown"])(
	"%s remains tied to the original revision and exact reader across later attempts",
	async (code) => {
		let now = 0;
		const operations = new ToolOperations(() => now);

		try {
			const first = await operations.start(
				"codex:task:1",
				"visibility",
				"public",
				async () => {
					throw new CliError("May have committed", code, undefined, {
						handle: "alice/original",
					});
				},
				"codex:task",
			);

			const second = await operations.start(
				"codex:task:2",
				"visibility",
				"private",
				async () => "private",
				"codex:task",
			);

			expect(operations.list("codex:task")).toMatchObject([
				{ id: first.id, state: "outcome_unknown", origin: "codex:task:1" },
				{ id: second.id, state: "complete", origin: "codex:task:2" },
			]);
			expect(operations.list("codex:tas")).toEqual([]);
			expect(operations.list("codex:task:1")).toEqual([]);
			now = 15 * 60_000;
			expect(operations.list("codex:task")).toMatchObject([{ id: first.id, state: "outcome_unknown" }]);
		} finally {
			operations.close();
		}
	},
);
