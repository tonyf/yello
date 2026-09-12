import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { newDirectionalLayout } from "@yellobook/server/directional-protocol";
import { CliError } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";
import type { DeliveryCoordinator } from "./coordinator";
import { fakeCodexServer } from "./fixtures/fake-codex-server";
import { assertNativeDeliveryPlatform, currentCliCommand, present, receive, runNativeDelivery } from "./runner";

test("native commands execute the original source entrypoint with quoted paths", async () => {
	const root = mkdtempSync("/tmp/yello-command-");

	try {
		const entrypoint = join(root, "worker's cli.ts");
		writeFileSync(entrypoint, "console.log(JSON.stringify(process.argv.slice(2)))");

		const child = Bun.spawn(["sh", "-c", `${currentCliCommand(process.execPath, entrypoint)} delivery ack`], {
			stdout: "pipe",
		});

		expect(await new Response(child.stdout).text()).toBe('["delivery","ack"]\n');
		expect(await child.exited).toBe(0);
		const executable = join(root, "compiled yello");
		writeFileSync(executable, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o700 });

		const compiled = Bun.spawn(
			["sh", "-c", `${currentCliCommand(executable, "/$bunfs/root/index.ts")} delivery ack`],
			{ stdout: "pipe" },
		);

		expect(await new Response(compiled.stdout).text()).toBe("delivery\nack\n");
		expect(await compiled.exited).toBe(0);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

for (const event of ["thread/closed", "thread/archived", "writer_fenced"] as const) {
	test(`${event} ends the delivery runner and removes its IPC socket`, async () => {
		const threadId = crypto.randomUUID();
		const native = fakeCodexServer(threadId);
		const chatId = crypto.randomUUID();
		const [own, peer] = newDirectionalLayout(chatId, crypto.randomUUID(), crypto.randomUUID()).directions;
		const receiving = Promise.withResolvers<void>();
		let aborted = false;

		const runtime = {
			serverUrl: "https://example.test",
			authAgentId: "runtime",
			agent: { id: own.agentId, handle: "alice/worker" },
			assertCurrent() {},
			api: {
				inspectDelivery: async () => ({ own, peer, tail: "0", peerTail: "0", receipt: null, owner: null }),
				claimWriter: async () => ({
					owner: { ownerId: crypto.randomUUID(), fencingToken: crypto.randomUUID() },
					nextPosition: "0",
				}),
				checkWriter: async () => {
					throw new CliError("Ownership changed", "writer_fenced");
				},
				async *stream(_chat: string, _query: unknown, signal: AbortSignal) {
					receiving.resolve();

					if (event === "writer_fenced")
						yield {
							entry: {
								direction: peer,
								position: "0",
								timestamp: "2026-09-10T00:00:00Z",
								record: {
									v: 2,
									type: "chat.message",
									chatId,
									authorAgentId: peer.agentId,
									operationId: crypto.randomUUID(),
									recordIndex: 0,
									message: {
										chatId,
										fromAgentId: peer.agentId,
										toAgentId: own.agentId,
										content: "must not be delivered",
										clientMessageId: crypto.randomUUID(),
										contentSha256: "hash",
										signature: {
											alg: "ES256",
											kid: "test",
											value: "signature",
											createdAt: "2026-09-10T00:00:00Z",
										},
									},
								},
							},
						};
					await new Promise<void>((resolve) =>
						signal.addEventListener(
							"abort",
							() => {
								aborted = true;
								resolve();
							},
							{ once: true },
						),
					);
				},
			},
		} as unknown as AgentRuntime;

		let socket: string | undefined;
		let stderr = "";

		const output = spyOn(process.stderr, "write").mockImplementation((chunk) => {
			stderr += String(chunk);
			socket ??= String(chunk).match(/YELLO_DELIVERY_SOCKET='([^']+)'/)?.[1];

			return true;
		});

		let finished = false;

		const running = runNativeDelivery(runtime, {
			chat: chatId,
			via: "codex",
			context: threadId,
			"native-socket": native.path,
		}).finally(() => {
			finished = true;
		});

		try {
			await receiving.promise;
			expect(socket).toBeDefined();
			expect(existsSync(socket!)).toBe(true);

			if (event !== "writer_fenced") native.notify(event, { threadId });
			const outcome = await Promise.race([running.then(() => "ended"), Bun.sleep(3000).then(() => "timeout")]);
			expect(outcome).toBe("ended");

			if (event === "writer_fenced") {
				expect(stderr).toContain("Writer ownership changed");
				expect(stderr).toContain("--review-owner and --review-tail");
				expect(
					native.requests.some((request) => request.method === "turn/start" || request.method === "turn/steer"),
				).toBe(false);
			}

			expect(aborted).toBe(true);
			expect(existsSync(socket!)).toBe(false);
		} finally {
			if (!finished) process.emit("SIGTERM");
			await running;
			output.mockRestore();
			native.close();
		}
	});
}

test("delivery reconnects honor Retry-After, back off failures, and reset after progress", async () => {
	const abort = new AbortController();
	const waits: number[] = [];
	let attempts = 0;

	const runtime = {
		api: {
			async *stream() {
				attempts++;

				if (attempts === 1) throw new CliError("Rate limited", "http_429", 429, undefined, undefined, 7);

				if (attempts === 3) yield { entry: {} };
				throw new TypeError("temporary disconnect");
			},
		},
	} as unknown as AgentRuntime;

	const coordinator = {
		blocked: false,
		inspection: { peer: { agentId: "peer", generation: "generation" } },
		nextReadPosition: "0",
		accept: () => true,
	} as unknown as DeliveryCoordinator;

	await receive(runtime, coordinator, abort.signal, async (ms) => {
		waits.push(ms);

		if (waits.length === 4) abort.abort();
	});
	expect(waits[0]).toBeGreaterThanOrEqual(7000);
	expect(waits[1]).toBeGreaterThanOrEqual(2000);
	expect(waits[2]).toBeGreaterThanOrEqual(1000);
	expect(waits[2]).toBeLessThan(2000);
	expect(waits[3]).toBeGreaterThanOrEqual(2000);
	expect(attempts).toBe(4);
});

test("presentation retries owner-check request deadlines without pausing", async () => {
	const lifetime = new AbortController();
	let calls = 0;

	const coordinator = {
		paused: false,
		tick: async () => {
			if (++calls === 1) throw new CliError("Owner check deadline expired", "request_timeout");
			lifetime.abort();
		},
	} as unknown as DeliveryCoordinator;

	const stderr = spyOn(process.stderr, "write").mockReturnValue(true);

	try {
		await present(coordinator, lifetime.signal, async () => {});
		expect(calls).toBe(2);
		expect(coordinator.paused).toBe(false);
	} finally {
		stderr.mockRestore();
	}
});

test("Windows native delivery fails clearly before inspecting or claiming a writer", () => {
	expect(() => assertNativeDeliveryPlatform("win32")).toThrow("Native delivery requires macOS or Linux");
	expect(() => assertNativeDeliveryPlatform("darwin")).not.toThrow();
	expect(() => assertNativeDeliveryPlatform("linux")).not.toThrow();
});

for (const reviewedTail of [undefined, "1", "2"]) {
	test(`recovery pins the externally reviewed tail before claiming ownership (${reviewedTail})`, async () => {
		let claim: unknown;

		const [own, peer] = newDirectionalLayout(
			crypto.randomUUID(),
			crypto.randomUUID(),
			crypto.randomUUID(),
		).directions;

		const runtime = {
			serverUrl: "https://example.test",
			authAgentId: "runtime",
			agent: { id: own.agentId, handle: "alice/worker" },
			assertCurrent() {},
			api: {
				// The old writer committed at position 1 after the operator reviewed tail 1.
				inspectDelivery: async () => ({
					own,
					peer,
					tail: "2",
					peerTail: "0",
					receipt: null,
					owner: { ownerId: "same-owner" },
				}),
				claimWriter: async (_chat: string, input: unknown) => {
					claim = input;
					throw new CliError("Stop before side effects", "claim_reached");
				},
			},
		} as unknown as AgentRuntime;

		await expect(
			runNativeDelivery(runtime, {
				chat: crypto.randomUUID(),
				via: "claude",
				context: crypto.randomUUID(),
				"review-owner": "same-owner",
				"review-tail": reviewedTail,
			}),
		).rejects.toMatchObject({
			code: reviewedTail === "2" ? "fence_installation_requires_inspection" : "startup_review_required",
		});

		if (reviewedTail === "2") expect(claim).toMatchObject({ expectedOwnerId: "same-owner", expectedPosition: "2" });
		else expect(claim).toBeUndefined();
	});
}

test("clean empty stream rollovers reset reconnect failures", async () => {
	const lifetime = new AbortController();
	let calls = 0;

	const runtime = {
		api: {
			async *stream() {
				if (++calls <= 2) throw new CliError("Unavailable", "http_503", 503);
				yield* [];
			},
		},
	} as unknown as AgentRuntime;

	const coordinator = {
		blocked: false,
		inspection: { peer: { agentId: "peer", generation: "generation" } },
		nextReadPosition: "0",
	} as unknown as DeliveryCoordinator;

	const waits: number[] = [];
	await receive(runtime, coordinator, lifetime.signal, async (ms) => {
		waits.push(ms);

		if (waits.length === 8) lifetime.abort();
	});
	expect(waits[1]).toBeGreaterThanOrEqual(2000);

	for (const ms of waits.slice(2)) {
		expect(ms).toBeGreaterThanOrEqual(1000);
		expect(ms).toBeLessThan(1500);
	}
});

test.each([
	["chat_not_found", 404, "chat_not_found"],
	["not_found", 404, "not_found"],
	["unavailable", 503, "fence_installation_requires_inspection"],
	["position_conflict", 409, "fence_installation_requires_inspection"],
] as const)("manual writer claim classifies %s without masking definitive errors", async (code, status, expected) => {
	const chatId = crypto.randomUUID();
	const [own, peer] = newDirectionalLayout(chatId, crypto.randomUUID(), crypto.randomUUID()).directions;
	const rejection = new CliError("Claim rejected", code, status);

	const runtime = {
		serverUrl: "https://example.test",
		authAgentId: "runtime",
		agent: { id: own.agentId, handle: "alice/worker" },
		assertCurrent() {},
		api: {
			inspectDelivery: async () => ({ own, peer, tail: "0", peerTail: "0", receipt: null, owner: null }),
			claimWriter: async () => {
				throw rejection;
			},
		},
	} as unknown as AgentRuntime;

	const running = runNativeDelivery(runtime, { chat: chatId, via: "claude", context: crypto.randomUUID() });

	if (status === 404) await expect(running).rejects.toBe(rejection);
	else await expect(running).rejects.toMatchObject({ code: expected });
});
