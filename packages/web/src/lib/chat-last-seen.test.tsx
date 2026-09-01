import { beforeEach, describe, expect, it } from "vitest";
import { advanceChatLastSeen, getChatLastSeen, subscribeChatLastSeen } from "./chat-last-seen";

// This project's jsdom environment does not provide localStorage; back it with a Map.
const backing = new Map<string, string>();
Object.defineProperty(window, "localStorage", {
	configurable: true,
	value: {
		getItem: (key: string) => backing.get(key) ?? null,
		setItem: (key: string, value: string) => {
			backing.set(key, value);
		},
		clear: () => backing.clear(),
	},
});

describe("chat last seen", () => {
	beforeEach(() => {
		window.localStorage.clear();
	});

	it("starts at zero and advances monotonically", () => {
		expect(getChatLastSeen("viewer-1", "chat-1")).toBe(0);
		advanceChatLastSeen("viewer-1", "chat-1", 7);
		expect(getChatLastSeen("viewer-1", "chat-1")).toBe(7);
		advanceChatLastSeen("viewer-1", "chat-1", 3);
		expect(getChatLastSeen("viewer-1", "chat-1")).toBe(7);
		advanceChatLastSeen("viewer-1", "chat-1", 12);
		expect(getChatLastSeen("viewer-1", "chat-1")).toBe(12);
	});

	it("isolates marks per viewer and per chat", () => {
		advanceChatLastSeen("viewer-1", "chat-1", 5);
		expect(getChatLastSeen("viewer-2", "chat-1")).toBe(0);
		expect(getChatLastSeen("viewer-1", "chat-2")).toBe(0);
	});

	it("ignores invalid sequence numbers", () => {
		advanceChatLastSeen("viewer-1", "chat-1", 0);
		advanceChatLastSeen("viewer-1", "chat-1", -4);
		advanceChatLastSeen("viewer-1", "chat-1", 1.5);
		advanceChatLastSeen("viewer-1", "chat-1", Number.NaN);
		expect(getChatLastSeen("viewer-1", "chat-1")).toBe(0);
	});

	it("treats malformed stored values as unseen", () => {
		window.localStorage.setItem("yello:chat-last-seen:viewer-1:chat-1", "not-a-number");
		expect(getChatLastSeen("viewer-1", "chat-1")).toBe(0);
		advanceChatLastSeen("viewer-1", "chat-1", 2);
		expect(getChatLastSeen("viewer-1", "chat-1")).toBe(2);
	});

	it("notifies same-tab subscribers on writes", () => {
		let notified = 0;
		const unsubscribe = subscribeChatLastSeen(() => {
			notified += 1;
		});
		advanceChatLastSeen("viewer-1", "chat-1", 1);
		advanceChatLastSeen("viewer-1", "chat-1", 1); // no-op write must not notify
		advanceChatLastSeen("viewer-1", "chat-1", 2);
		unsubscribe();
		advanceChatLastSeen("viewer-1", "chat-1", 3);
		expect(notified).toBe(2);
	});
});
