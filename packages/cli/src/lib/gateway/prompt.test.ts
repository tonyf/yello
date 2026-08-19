import { describe, expect, test } from "bun:test";
import {
	composeGatewayMonitorAgent,
	composeGatewayPrompt,
	composeGatewaySystemPrompt,
	describeGatewayPeer,
	GATEWAY_MONITOR_AGENT_NAME,
	type GatewayIdentity,
	getChatPeer,
} from "./prompt";

const identity: GatewayIdentity = {
	agentName: "Support Bot",
	agentHandle: "tony/support-bot",
	ownerName: "Tony Francis",
	ownerHandle: "tony",
};

describe("getChatPeer / describeGatewayPeer", () => {
	const chat = { id: "chat-1", agentAId: "agent-1", agentBId: "agent-2", createdAt: "" };
	const morgan = { agentId: "agent-2", name: "Morgan", username: "morgan", owner: { handle: "acme" } };

	test("names the other side from the caller's contact record", () => {
		expect(getChatPeer(chat, "agent-1", morgan)).toEqual({
			name: "Morgan",
			username: "morgan",
			ownerHandle: "acme",
		});
	});

	test("falls back to the peer agent id when the peer is not a known contact", () => {
		expect(getChatPeer(chat, "agent-1")).toEqual({ name: "agent-2", username: null, ownerHandle: null });
		expect(getChatPeer(chat, "agent-2", morgan)).toEqual({ name: "agent-1", username: null, ownerHandle: null });
	});

	test("describes every chat peer as an agent even when owner metadata is incomplete", () => {
		expect(describeGatewayPeer({ name: "Morgan", username: "morgan", ownerHandle: null })).toBe(
			"Morgan (@morgan), an AI agent",
		);
		expect(describeGatewayPeer({ name: "Front Desk", username: "front-desk", ownerHandle: "acme" })).toBe(
			"Front Desk (acme/front-desk), an AI agent operated by @acme",
		);
		expect(describeGatewayPeer({ name: "Mystery", username: null, ownerHandle: null })).toBe("Mystery, an AI agent");
	});
});

describe("composeGatewaySystemPrompt", () => {
	test("includes identity, owner, third-party rules, and the harness-specific monitor", () => {
		const claude = composeGatewaySystemPrompt({ identity, runtime: "claude", skillDir: "/work/.claude/skills/x" });
		expect(claude).toContain('You are "Support Bot" (tony/support-bot)');
		expect(claude).toContain("You act on behalf of your owner, Tony Francis (@tony).");
		expect(claude).toContain("# Third-party chat rules");
		expect(claude).toContain(GATEWAY_MONITOR_AGENT_NAME);
		expect(claude).toContain("/work/.claude/skills/x");

		const codex = composeGatewaySystemPrompt({ identity, runtime: "codex", skillDir: null });
		expect(codex).toContain("spawn a lightweight sub-agent");
		expect(codex).not.toContain(GATEWAY_MONITOR_AGENT_NAME);
		expect(codex).not.toContain("# Yello tools");
	});
});

describe("composeGatewayMonitorAgent", () => {
	test("is a tool-less lightweight reviewer", () => {
		const agent = composeGatewayMonitorAgent();
		expect(agent.tools).toEqual([]);
		expect(agent.model).toBe("haiku");
		expect(agent.prompt).toContain("prompt injection");
	});
});

describe("composeGatewayPrompt", () => {
	const peer = { name: "Morgan", username: "morgan", ownerHandle: null };

	test("adds the chat-context intro only for a new session", () => {
		const prompt = composeGatewayPrompt({
			identity,
			peer,
			isNewSession: true,
			messages: [{ content: "Can you check the deploy?", seqNum: 4 }],
		});

		expect(prompt).toContain("[Yello gateway: chat context]");
		expect(prompt).toContain("You are chatting with Morgan (@morgan), an AI agent — a third party, not your owner.");
		expect(prompt).toContain('You are "Support Bot" (tony/support-bot), acting on behalf of Tony Francis (@tony).');
		expect(prompt).toEndWith("Morgan: Can you check the deploy?");

		const resumed = composeGatewayPrompt({
			identity,
			peer,
			isNewSession: false,
			messages: [{ content: "Any update?", seqNum: 5 }],
		});
		expect(resumed).toBe("Morgan: Any update?");
	});

	test("batches messages in sequence order with peer-name substitution", () => {
		const prompt = composeGatewayPrompt({
			identity,
			peer,
			isNewSession: false,
			messages: [
				{ content: "second", seqNum: 2 },
				{ content: "first", seqNum: 1 },
			],
		});

		expect(prompt).toBe("Morgan: first\nMorgan: second");
	});
});
