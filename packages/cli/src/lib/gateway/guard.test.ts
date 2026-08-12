import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatPermissionsSource, PiiModes } from "@yellobook/core";
import { guardGatewayReply } from "./guard";

describe("guardGatewayReply", () => {
	let previousSocket: string | undefined;

	beforeAll(() => {
		previousSocket = process.env.YELLO_PRIVACY_FILTER_SOCKET;
		// Point the daemon socket at nothing so the model stage is skipped and
		// these tests exercise the regex stage deterministically.
		process.env.YELLO_PRIVACY_FILTER_SOCKET = join(tmpdir(), "yello-guard-test-missing.sock");
	});

	afterAll(() => {
		if (previousSocket === undefined) delete process.env.YELLO_PRIVACY_FILTER_SOCKET;
		else process.env.YELLO_PRIVACY_FILTER_SOCKET = previousSocket;
	});

	test("withholds the reply when PII modes cannot be read", async () => {
		let calls = 0;
		const api: ChatPermissionsSource = {
			getChatPolicy: async () => {
				calls += 1;
				throw new Error("503: policy fetch unavailable");
			},
		};
		expect(await guardGatewayReply(api, "chat-1", "agent-1", "reach me at a@b.co", { retryDelayMs: 1 })).toEqual({
			ok: false,
		});
		expect(calls).toBe(2);
	});

	test("redacts redact-mode categories before the reply goes out", async () => {
		const api: ChatPermissionsSource = {
			getChatPolicy: async () => ({ modes: { email: "redact" } as PiiModes }),
		};
		const result = await guardGatewayReply(api, "chat-1", "agent-1", "reach me at a@b.co", { retryDelayMs: 1 });
		expect(result).toEqual({ ok: true, text: "reach me at [redacted email]", redacted: true, modelActive: false });
	});

	test("recovers when the modes fetch succeeds on retry", async () => {
		let calls = 0;
		const api: ChatPermissionsSource = {
			getChatPolicy: async () => {
				calls += 1;
				if (calls === 1) throw new Error("transient upstream failure");
				return { modes: { email: "allow" } as PiiModes };
			},
		};
		const result = await guardGatewayReply(api, "chat-1", "agent-1", "hello there", { retryDelayMs: 1 });
		expect(result).toEqual({ ok: true, text: "hello there", redacted: false, modelActive: false });
	});

	test("fails closed when the modes lookup never resolves", async () => {
		let aborted = 0;
		const api: ChatPermissionsSource = {
			getChatPolicy: (_chatId, _agentId, options) => {
				options?.signal?.addEventListener("abort", () => {
					aborted += 1;
				});
				return new Promise<never>(() => {});
			},
		};
		const result = await guardGatewayReply(api, "chat-1", "agent-1", "private", {
			permissionsTimeoutMs: 5,
			retryDelayMs: 1,
		});
		expect(result).toEqual({ ok: false });
		expect(aborted).toBe(2);
	});
});
