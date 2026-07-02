import { type ChatGuard, createGuard, type PiiLabel } from "@nationaldesignstudio/rampart";
import { describe, expect, it, vi } from "vitest";
import { ChatPiiGuards, clientRedactLabels, type PiiModes } from "@/lib/pii-guard";

const ALL_REDACT: PiiModes = {
	email: "redact",
	phone: "redact",
	ssn: "redact",
	credit_card: "redact",
	api_key: "redact",
};

/** Real rampart guard, deterministic recognizers only — no model download. */
const heuristicsLoader = (keepLabels: readonly PiiLabel[]) =>
	createGuard({ heuristicsOnly: true, keepLabels: [...keepLabels] });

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

	it("keeps every label except the redact-mode ones", async () => {
		const load = vi.fn(heuristicsLoader);
		const guards = new ChatPiiGuards(load);
		await guards.get("chat-1", { email: "redact", ssn: "allow" });
		expect(load).toHaveBeenCalledTimes(1);
		const keep = load.mock.calls[0]?.[0] as readonly PiiLabel[];
		expect(keep).not.toContain("EMAIL");
		// Non-redact Yello categories and non-Yello rampart classes stay untouched.
		for (const label of ["SSN", "PHONE", "GIVEN_NAME", "SURNAME", "URL", "CITY"]) {
			expect(keep).toContain(label);
		}
	});

	it("caches per chat and rebuilds when the redact set changes", async () => {
		const load = vi.fn(heuristicsLoader);
		const guards = new ChatPiiGuards(load);
		const first = guards.get("chat-1", ALL_REDACT);
		expect(guards.get("chat-1", { ...ALL_REDACT })).toBe(first);
		expect(load).toHaveBeenCalledTimes(1);

		guards.get("chat-1", { ...ALL_REDACT, email: "allow" });
		expect(load).toHaveBeenCalledTimes(2);
		// A second chat gets its own guard (own placeholder session table).
		guards.get("chat-2", ALL_REDACT);
		expect(load).toHaveBeenCalledTimes(3);
	});
});

describe("ChatPiiGuards.protect", () => {
	it("redacts redact-mode values on-device with stable placeholders", async () => {
		const guards = new ChatPiiGuards(heuristicsLoader);
		const first = await guards.protect("chat-1", ALL_REDACT, "reach me at tony@example.com or 472-81-0094");
		expect(first.redacted).toBe(true);
		expect(first.text).not.toContain("tony@example.com");
		expect(first.text).not.toContain("472-81-0094");
		expect(first.text).toContain("[EMAIL_1]");
		expect(first.text).toContain("[SSN_1]");

		// Same value in a later message reuses the same placeholder.
		const second = await guards.protect("chat-1", ALL_REDACT, "again: tony@example.com");
		expect(second.text).toContain("[EMAIL_1]");
	});

	it("passes allow/ask values through so server-side grants still see them", async () => {
		const guards = new ChatPiiGuards(heuristicsLoader);
		const modes: PiiModes = { ...ALL_REDACT, email: "ask" };
		const result = await guards.protect("chat-1", modes, "reach me at tony@example.com");
		expect(result.redacted).toBe(false);
		expect(result.text).toBe("reach me at tony@example.com");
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

	it("falls back to regex and retries the loader after a guard failure", async () => {
		const broken = { protect: () => Promise.reject(new Error("boom")) } as unknown as ChatGuard;
		const load = vi.fn().mockResolvedValue(broken);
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
