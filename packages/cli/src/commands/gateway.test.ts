import { describe, expect, test } from "bun:test";
import { gatewayMessageReceivedLog, gatewayRunnerFailureLog } from "../lib/gateway/logging.js";
import { RunnerError } from "../lib/gateway/runners.js";

describe("gateway privacy-safe output", () => {
	test("incoming message logging contains metadata only", () => {
		const log = gatewayMessageReceivedLog({
			chatId: "chat-sensitive",
			peerName: "Peer",
			seqNum: 42,
			authorAgentId: "agent-1",
		});
		expect(log.message).toBe("[chat chat-sen] received message 42 from Peer");
		expect(log.metadata).toEqual({ chatId: "chat-sensitive", seqNum: 42, authorAgentId: "agent-1" });
		expect(log).not.toHaveProperty("content");
	});

	test("runner failure logging does not include runner output that may echo incoming content", () => {
		const log = gatewayRunnerFailureLog({
			chatId: "chat-sensitive",
			attempt: 2,
			error: new Error("secret runner output"),
		});
		expect(log.message).toBe("[chat chat-sen] runner failed (attempt 2/2)");
		expect(log.metadata).toEqual({ chatId: "chat-sensitive", attempt: 2, errorType: "Error" });
		expect(JSON.stringify(log)).not.toContain("secret runner output");
	});

	test("runner failure logging surfaces the static RunnerError summary but never its detail tail", () => {
		const log = gatewayRunnerFailureLog({
			chatId: "chat-sensitive",
			attempt: 1,
			error: new RunnerError("Codex runner returned no agent message.", "\nsecret echoed content"),
		});
		expect(log.message).toBe("[chat chat-sen] runner failed (attempt 1/2): Codex runner returned no agent message.");
		expect(JSON.stringify(log)).not.toContain("secret echoed content");
	});
});
