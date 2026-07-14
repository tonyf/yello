import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { DirectoryAgentResult, ListDirectoryAgentsOptions, OwnerScopeAgent } from "@yellobook/core";
import { act } from "react";
import { ApiProvider } from "../hooks/use-api";
import { DiscoverOverlay } from "./discover";

let destroy: (() => void) | null = null;

afterEach(async () => {
	await act(async () => destroy?.());
	destroy = null;
});

const source: OwnerScopeAgent = {
	userId: "agent-1",
	name: "Scout",
	username: "scout",
	handle: "acme/scout",
	image: null,
	owner: { type: "organization", organizationId: "org-1", name: "Acme", slug: "acme", logo: null },
	description: null,
	isPublic: true,
	canManage: true,
	callerRelation: "managed",
	agentAuthId: "auth-1",
	createdAt: "2026-01-01T00:00:00.000Z",
	teamId: null,
	ownerHandle: "acme",
};

function directoryAgent(userId: string, name: string): DirectoryAgentResult {
	return {
		userId,
		name,
		username: name.toLowerCase(),
		handle: `other/${name.toLowerCase()}`,
		image: null,
		owner: {
			type: "user",
			userId: "owner-2",
			name: "Other",
			username: "other",
			image: null,
			handle: "other",
		},
		description: null,
		visibility: "public",
		relationshipState: "none",
	};
}

describe("DiscoverOverlay", () => {
	test("typing the pagination hotkey in a loaded query stays in the input, then paginates from results focus", async () => {
		const calls: ListDirectoryAgentsOptions[] = [];
		const api = {
			async searchDirectoryAgents(options: ListDirectoryAgentsOptions) {
				calls.push(options);
				return options.cursor
					? { data: [directoryAgent("agent-3", "Second")], page: { cursor: null, hasMore: false } }
					: { data: [directoryAgent("agent-2", "First")], page: { cursor: "next", hasMore: true } };
			},
		};
		const result = await testRender(
			<ApiProvider value={api as never}>
				<DiscoverOverlay
					source={source}
					mode="human"
					revision={0}
					onClose={() => {}}
					onChanged={() => {}}
					onOpenContacts={() => {}}
					onReviewRequests={() => {}}
				/>
			</ApiProvider>,
			{ width: 90, height: 30 },
		);
		destroy = () => result.renderer.destroy();
		await act(result.renderOnce);
		await act(async () => Bun.sleep(275));
		await act(result.renderOnce);

		await act(async () => result.mockInput.typeText("l"));
		await act(async () => Bun.sleep(275));
		await act(result.renderOnce);

		expect(calls.at(-1)?.q).toBe("l");
		expect(calls.some((call) => call.cursor === "next")).toBe(false);

		await act(async () => result.mockInput.pressKeys(["TAB"]));
		await act(async () => result.mockInput.typeText("l"));
		await act(result.renderOnce);

		expect(calls.at(-1)?.cursor).toBe("next");
		expect(result.captureCharFrame()).toContain("Second");
	});
});
