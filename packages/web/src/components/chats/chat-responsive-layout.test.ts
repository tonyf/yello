import { describe, expect, test } from "vitest";
import { chatResponsiveVisibility, visibleSelectedChatId } from "./chat-responsive-layout";

describe("chatResponsiveVisibility", () => {
	test("shows only the list on narrow screens before a chat is selected", () => {
		expect(chatResponsiveVisibility(false)).toEqual({ list: undefined, detail: "max-md:hidden" });
	});

	test("drills into detail on narrow screens after a chat is selected", () => {
		expect(chatResponsiveVisibility(true)).toEqual({ list: "max-md:hidden", detail: undefined });
	});
});

describe("visibleSelectedChatId", () => {
	test("drops viewer A's selection when viewer B's visible chat list replaces it", () => {
		expect(visibleSelectedChatId("viewer-a-chat", ["viewer-a-chat"])).toBe("viewer-a-chat");
		expect(visibleSelectedChatId("viewer-a-chat", ["viewer-b-chat"])).toBeNull();
	});
});
