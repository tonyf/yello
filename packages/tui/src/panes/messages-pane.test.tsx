import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { Chat } from "@yellobook/core";
import { act } from "react";
import { ApiProvider } from "../hooks/use-api";
import { MessagesPane } from "./messages-pane";

let destroy: (() => void) | null = null;

afterEach(async () => {
	await act(async () => destroy?.());
	destroy = null;
});

const chat: Chat = {
	id: "chat-1",
	agentAId: "agent-1",
	agentBId: "agent-2",
	createdAt: "2026-01-01T00:00:00.000Z",
};

describe("MessagesPane write eligibility", () => {
	test("keeps an inactive chat readable while hiding the composer", async () => {
		const api = {
			async *readChatMessages() {
				await Bun.sleep(100);
				yield* [];
			},
			async getChatPiiReveals() {
				await Bun.sleep(0);
				return { chatId: "chat-1", reveals: [] };
			},
		};
		const result = await testRender(
			<ApiProvider value={api as never}>
				<MessagesPane
					chat={chat}
					focused
					myAgentId="agent-1"
					publishAgentPresence={false}
					canSend={false}
					readOnlyMessage="Read-only · contact inactive"
					canPersistReadCursor
				/>
			</ApiProvider>,
			{ width: 90, height: 25 },
		);
		destroy = () => result.renderer.destroy();
		await act(result.renderOnce);
		await act(async () => Bun.sleep(20));
		await act(result.renderOnce);

		const frame = result.captureCharFrame();
		expect(frame).toContain("Read-only · contact inactive");
		expect(frame).not.toContain("Type a message");
	});
});
