import { describe, expect, it, vi } from "vitest";
import { ChatPiiGuards, clientRedactLabels, detectorFromNer, type PiiModes } from "@/lib/pii-guard";

const ALL_REDACT: PiiModes = {
	email: "redact",
	phone: "redact",
	ssn: "redact",
	credit_card: "redact",
	api_key: "redact",
};

/** Real rampart detection, deterministic recognizers only — no model download. */
const heuristicsLoader = async () => detectorFromNer(null);

describe("clientRedactLabels", () => {
	it("maps redact-mode categories to rampart labels", () => {
		expect(clientRedactLabels(ALL_REDACT)).toEqual(["CREDIT_CARD", "EMAIL", "PHONE", "SSN"]);
	});

	it("leaves allow/ask/deny categories to the server", () => {
		expect(
			clientRedactLabels({ email: "allow", phone: "ask", ssn: "deny", credit_card: "redact", api_key: "redact" }),
		).toEqual(["CREDIT_CARD"]);
	});

	it("is empty without a policy", () => {
		expect(clientRedactLabels(undefined)).toEqual([]);
		expect(clientRedactLabels({})).toEqual([]);
	});
});

describe("ChatPiiGuards.get", () => {
	it("returns null (and never loads) when nothing is client-redactable", () => {
		const load = vi.fn();
		const guards = new ChatPiiGuards(load);
		expect(guards.get("chat-1", { email: "allow", phone: "ask" })).toBeNull();
		expect(guards.get("chat-1", undefined)).toBeNull();
		expect(load).not.toHaveBeenCalled();
	});

	it("loads the detector once and shares it across chats", async () => {
		const load = vi.fn(heuristicsLoader);
		const guards = new ChatPiiGuards(load);
		const first = guards.get("chat-1", ALL_REDACT);
		expect(guards.get("chat-1", { ...ALL_REDACT, email: "allow" })).toBe(first);
		expect(guards.get("chat-2", ALL_REDACT)).toBe(first);
		expect(load).toHaveBeenCalledTimes(1);
	});
});

describe("ChatPiiGuards.protect", () => {
	it("redacts redact-mode values on-device", async () => {
		const guards = new ChatPiiGuards(heuristicsLoader);
		const result = await guards.protect("chat-1", ALL_REDACT, "reach me at tony@example.com or 472-81-0094");
		expect(result.redacted).toBe(true);
		expect(result.text).not.toContain("tony@example.com");
		expect(result.text).not.toContain("472-81-0094");
		expect(result.text).toContain("[redacted email]");
		expect(result.text).toContain("[redacted ssn]");
	});

	it("passes allow/ask values through so server-side grants still see them", async () => {
		const guards = new ChatPiiGuards(heuristicsLoader);
		const modes: PiiModes = { ...ALL_REDACT, email: "ask" };
		const result = await guards.protect("chat-1", modes, "reach me at tony@example.com");
		expect(result.redacted).toBe(false);
		expect(result.text).toBe("reach me at tony@example.com");
	});

	it("keeps an ask-mode value nested inside a redact-mode span raw", async () => {
		// A redact-mode URL wrapping an ask-mode email: replacing the URL would
		// swallow the email before the server can run its grant/deny flow, so the
		// whole overlapping span must stay on the wire raw.
		const guards = new ChatPiiGuards(heuristicsLoader);
		const modes: PiiModes = { url: "redact", email: "ask" };
		const result = await guards.protect("chat-1", modes, "see https://tony@example.com/ now");
		expect(result.redacted).toBe(false);
		expect(result.text).toBe("see https://tony@example.com/ now");
	});

	it("still redacts redact-mode spans that do not overlap a non-redact value", async () => {
		const guards = new ChatPiiGuards(heuristicsLoader);
		const modes: PiiModes = { url: "redact", email: "ask" };
		const result = await guards.protect("chat-1", modes, "docs at https://example.com/setup");
		expect(result.redacted).toBe(true);
		expect(result.text).toBe("docs at [redacted url]");
	});

	it("passes ask-mode deterministic values through so server-side grants still see them", async () => {
		const load = vi.fn();
		const guards = new ChatPiiGuards(load);
		const result = await guards.protect("chat-1", { secret: "ask" }, "password: hunter2hunter2");
		expect(result).toEqual({ text: "password: hunter2hunter2", redacted: false });
		expect(load).not.toHaveBeenCalled();
	});

	it("redacts label-less secrets with regex without loading rampart", async () => {
		const load = vi.fn();
		const guards = new ChatPiiGuards(load);
		const result = await guards.protect("chat-1", { secret: "redact" }, "use password: hunter2hunter2");
		expect(result).toEqual({ text: "use [redacted secret]", redacted: true });
		expect(load).not.toHaveBeenCalled();
	});

	it("redacts date and api key values with regex without loading rampart", async () => {
		const load = vi.fn();
		const guards = new ChatPiiGuards(load);
		const result = await guards.protect(
			"chat-1",
			{ date: "redact", api_key: "redact" },
			"due 2026-07-02 with key yl_abcdefghijklmnop",
		);
		expect(result).toEqual({
			text: "due [redacted date] with key [redacted api key]",
			redacted: true,
		});
		expect(load).not.toHaveBeenCalled();
	});

	it("passes text through untouched when no policy is visible", async () => {
		const load = vi.fn();
		const guards = new ChatPiiGuards(load);
		const result = await guards.protect("chat-1", undefined, "reach me at tony@example.com");
		expect(result).toEqual({ text: "reach me at tony@example.com", redacted: false });
		expect(load).not.toHaveBeenCalled();
	});

	it("falls back to regex and retries the loader after a detector failure", async () => {
		const load = vi.fn().mockResolvedValue(() => Promise.reject(new Error("boom")));
		const guards = new ChatPiiGuards(load);
		const result = await guards.protect(
			"chat-1",
			{ email: "redact", secret: "redact" },
			"reach me at tony@example.com password: hunter2hunter2",
		);
		expect(result).toEqual({
			text: "reach me at [redacted email] [redacted secret]",
			redacted: true,
		});

		await guards.protect("chat-1", { email: "redact", secret: "redact" }, "hello");
		expect(load).toHaveBeenCalledTimes(2);
	});
});
