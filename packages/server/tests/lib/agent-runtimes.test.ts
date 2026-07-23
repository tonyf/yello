import {
	activeCapabilityNames,
	buildAuthRequestHeaders,
	normalizeRuntimeUserCode,
	verifyRuntimeUserCode,
} from "@server/features/agents/agent-runtime-helpers";
import { describe, expect, it } from "vitest";

describe("buildAuthRequestHeaders", () => {
	it("preserves browser provenance for Better Auth CSRF checks", () => {
		const headers = buildAuthRequestHeaders(
			{ "content-type": "application/json" },
			new Headers({
				host: "api.yello.test",
				"x-forwarded-host": "app.yello.test",
				"x-forwarded-proto": "https",
				origin: "https://app.yello.test",
				referer: "https://app.yello.test/device/approve?agent_id=agent-1",
				cookie: "better-auth.session_token=session-token",
			}),
		);

		expect(headers.get("content-type")).toBe("application/json");
		expect(headers.get("host")).toBe("app.yello.test");
		expect(headers.get("x-forwarded-host")).toBe("app.yello.test");
		expect(headers.get("x-forwarded-proto")).toBe("https");
		expect(headers.get("origin")).toBe("https://app.yello.test");
		expect(headers.get("referer")).toBe("https://app.yello.test/device/approve?agent_id=agent-1");
		expect(headers.get("cookie")).toBe("better-auth.session_token=session-token");
	});

	it("does not overwrite an explicit authorization header", () => {
		const headers = buildAuthRequestHeaders(
			{ authorization: "Bearer explicit" },
			new Headers({ authorization: "Bearer browser", origin: "https://app.yello.test" }),
		);

		expect(headers.get("authorization")).toBe("Bearer explicit");
		expect(headers.get("origin")).toBe("https://app.yello.test");
	});

	it("returns only unexpired active runtime capability names", () => {
		expect(
			activeCapabilityNames(
				[
					{ capability: "profile:read", expiresAt: null },
					{ capability: "chats:read", expiresAt: "2026-06-16T12:30:00.000Z" },
					{ capability: "chats:send", expiresAt: new Date("2026-06-16T11:59:00.000Z") },
					{ capability: "contacts:list", expiresAt: "not-a-date" },
				],
				new Date("2026-06-16T12:00:00.000Z"),
			),
		).toEqual(["profile:read", "chats:read"]);
	});

	it("matches Agent Auth user-code normalization and SHA-256 encoding", async () => {
		const expectedHash = "_IPxmhTPUXdvJSDfpXKwiwk68eIrPyjS_h7fgJcZjGU";

		expect(normalizeRuntimeUserCode("abcd efgh")).toBe("ABCD-EFGH");
		expect(await verifyRuntimeUserCode("abcd-efgh", expectedHash)).toBe(true);
		expect(await verifyRuntimeUserCode("WXYZ-2345", expectedHash)).toBe(false);
		expect(await verifyRuntimeUserCode("ABCD-EFGH", null)).toBe(false);
	});
});
