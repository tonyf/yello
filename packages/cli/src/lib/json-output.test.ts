import { describe, expect, test } from "bun:test";
import { CliError, errorDocument, event, FORMAT_VERSION, success } from "@/lib/json-output";

describe("v2 output contract", () => {
	test("success documents and events are versioned", () => {
		expect(success("profile", { id: "a" }, { serverUrl: "https://example.test" })).toEqual({
			formatVersion: 2,
			command: "profile",
			ok: true,
			data: { id: "a" },
			meta: { serverUrl: "https://example.test" },
		});
		expect(event("chat.message", { seqNum: 3 }).formatVersion).toBe(FORMAT_VERSION);
	});

	test("structured errors preserve transport metadata", () => {
		expect(errorDocument(new CliError("rate limited", "rate_limited", 429, { quota: 0 }, "req-1", 8))).toEqual({
			formatVersion: 2,
			ok: false,
			error: {
				code: "rate_limited",
				message: "rate limited",
				status: 429,
				requestId: "req-1",
				retryAfterSeconds: 8,
				details: { quota: 0 },
			},
		});
	});
});
