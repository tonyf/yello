import { describe, expect, test, vi } from "vitest";

const { appendJsonRecord } = vi.hoisted(() => ({
	appendJsonRecord: vi.fn(async () => {
		throw new Error("S2 unavailable");
	}),
}));
vi.mock("@server/infra/s2", () => ({
	appendJsonRecord,
	chatStreamName: (chatId: string) => `chats/${chatId}`,
	createS2Basin: () => ({}),
}));

const { appendDataSharingEvent } = await import("@server/features/data-sharing/events");

describe("data-sharing control events", () => {
	test("remain advisory when S2 delivery fails", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		await expect(
			appendDataSharingEvent({
				chatId: "chat-1",
				event: "permission.request.decided",
				senderAgentId: "agent-1",
				refId: "request-1",
			}),
		).resolves.toBeUndefined();
		expect(error).toHaveBeenCalled();
		error.mockRestore();
	});
});
