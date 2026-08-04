import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { Chat, Contact, OwnerScopeAgent } from "@yellobook/core";
import { act } from "react";
import { ApiProvider } from "../hooks/use-api";
import { NewChatOverlay } from "./new-chat";

let destroy: (() => void) | null = null;

afterEach(async () => {
	await act(async () => destroy?.());
	destroy = null;
});

const source: OwnerScopeAgent = {
	agentId: "agent-1",
	name: "Scout",
	username: "scout",
	handle: "acme/scout",
	image: null,
	owner: { type: "organization", organizationId: "org-1", name: "Acme", slug: "acme", logo: null },
	description: null,
	isPublic: true,
	canManage: true,
	callerRelation: "managed",
	createdAt: "2026-01-01T00:00:00.000Z",
	teamId: null,
	ownerHandle: "acme",
};

const peer: Contact = {
	contactId: "contact-2",
	contactAgentId: "agent-2",
	tags: [],
	createdAt: "2026-01-01T00:00:00.000Z",
	outboundPolicy: { version: 2, rules: {} },
	available: true,
	peer: {
		agentId: "agent-2",
		name: "Planner",
		username: "planner",
		handle: "other/planner",
		image: null,
		owner: {
			type: "user",
			userId: "owner-2",
			name: "Other",
			username: "other",
			image: null,
			handle: "other",
		},
	},
};

const chat: Chat = {
	id: "chat-1",
	agentAId: "agent-1",
	agentBId: "agent-2",
	createdAt: "2026-01-01T00:00:00.000Z",
};

describe("NewChatOverlay", () => {
	test("selects the canonical chat returned by create", async () => {
		const calls: string[] = [];
		const created: Array<{ chat: Chat; notice: string }> = [];
		const api = {
			async listContacts() {
				return { data: [peer], page: { cursor: null, hasMore: false } };
			},
			async createChat() {
				calls.push("create");
				return { ...chat, created: true };
			},
		};

		const result = await testRender(
			<ApiProvider value={api as never}>
				<NewChatOverlay
					source={source}
					ownerScopeAgents={[source]}
					mode="human"
					humanUserId="human-1"
					initialPeer={{ kind: "contact", agentId: "agent-2", name: "Planner", handle: "other/planner" }}
					onCreated={(chat, notice) => created.push({ chat, notice })}
					onClose={() => {}}
				/>
			</ApiProvider>,
			{ width: 90, height: 30 },
		);
		destroy = () => result.renderer.destroy();
		await act(result.renderOnce);
		await act(async () => Bun.sleep(20));
		await act(result.renderOnce);

		await act(async () => Bun.sleep(20));
		await act(result.renderOnce);

		expect(calls).toEqual(["create"]);
		expect(created).toEqual([{ chat, notice: "Chat created" }]);
	});
});
