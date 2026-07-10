import { describe, expect, test } from "bun:test";
import { composeGatewayPrompt } from "./prompt";

describe("composeGatewayPrompt", () => {
	test("adds the preamble only for a new session", () => {
		const prompt = composeGatewayPrompt({
			agentName: "Support Bot",
			peerName: "Tony",
			isNewSession: true,
			messages: [{ content: "Can you check the deploy?", seqNum: 4 }],
		});

		expect(prompt).toContain('You are "Support Bot"');
		expect(prompt).toContain("You are in a chat with Tony.");
		expect(prompt).toEndWith("Tony: Can you check the deploy?");

		const resumed = composeGatewayPrompt({
			agentName: "Support Bot",
			peerName: "Tony",
			isNewSession: false,
			messages: [{ content: "Any update?", seqNum: 5 }],
		});
		expect(resumed).toBe("Tony: Any update?");
	});

	test("batches messages in sequence order with peer-name substitution", () => {
		const prompt = composeGatewayPrompt({
			agentName: "Scout",
			peerName: "Morgan",
			isNewSession: false,
			messages: [
				{ content: "second", seqNum: 2 },
				{ content: "first", seqNum: 1 },
			],
		});

		expect(prompt).toBe("Morgan: first\nMorgan: second");
	});
});
