import { describe, expect, test } from "bun:test";
import type { ChatPiiReveal, ChatPiiRevealsResponse } from "./api";
import {
	containsPiiRevealTokens,
	createPiiRevealResolver,
	PII_REVEAL_TOKEN_PATTERN,
	resolvePiiRevealTokens,
} from "./pii-reveals";

const emailId = "123e4567-e89b-12d3-a456-426614174000";
const phoneId = "123e4567-e89b-12d3-a456-426614174001";
const ssnId = "123e4567-e89b-12d3-a456-426614174002";
const apiKeyId = "123e4567-e89b-12d3-a456-426614174003";
const pendingEmailId = "123e4567-e89b-12d3-a456-426614174004";

function reveal(id: string, category: string, value: string | null, revokedAt: string | null = null): ChatPiiReveal {
	return { id, category, value, revokedAt };
}

function response(reveals: ChatPiiReveal[]): ChatPiiRevealsResponse {
	return { chatId: "chat-1", reveals };
}

describe("PII reveal tokens", () => {
	test("matches only strict UUID reference tokens", () => {
		expect(containsPiiRevealTokens(`hello [[pii:${emailId}]]`)).toBe(true);
		expect(containsPiiRevealTokens("[[pii:not-a-uuid]]")).toBe(false);
		expect(containsPiiRevealTokens(`[[pii:${emailId.replaceAll("-", "")}]]`)).toBe(false);
		expect(containsPiiRevealTokens(`[[pii:${emailId}x]]`)).toBe(false);
		expect(containsPiiRevealTokens(`[[PII:${emailId}]]`)).toBe(false);

		PII_REVEAL_TOKEN_PATTERN.lastIndex = 0;
		expect(`[[pii:${emailId}]]`.match(PII_REVEAL_TOKEN_PATTERN)).toEqual([`[[pii:${emailId}]]`]);
	});

	test("leaves malformed tokens as text", () => {
		const content = `bad [[pii:${emailId}x]] token`;
		const byId = new Map([[emailId, reveal(emailId, "email", "tony@example.com")]]);

		expect(resolvePiiRevealTokens(content, byId)).toBe(content);
	});

	test("resolves active, revoked, unknown, and unavailable reveals", () => {
		const byId = new Map([
			[emailId, reveal(emailId, "email", "tony@example.com")],
			[pendingEmailId, reveal(pendingEmailId, "email", null)],
			[ssnId, reveal(ssnId, "ssn", null, "2026-07-02T00:00:00.000Z")],
			[apiKeyId, reveal(apiKeyId, "custom", null, "2026-07-02T00:00:00.000Z")],
		]);

		expect(resolvePiiRevealTokens(`email [[pii:${emailId}]] ssn [[pii:${ssnId}]]`, byId)).toBe(
			"email tony@example.com ssn [SSN revoked]",
		);
		expect(resolvePiiRevealTokens(`pending [[pii:${pendingEmailId}]]`, byId)).toBe("pending [shared email]");
		expect(resolvePiiRevealTokens(`unknown [[pii:${phoneId}]]`, byId)).toBe("unknown [shared value revoked]");
		expect(resolvePiiRevealTokens(`missing map [[pii:${emailId}]]`, undefined)).toBe("missing map [shared value]");
		expect(resolvePiiRevealTokens(`unknown category [[pii:${apiKeyId}]]`, byId)).toBe(
			"unknown category [value revoked]",
		);
	});

	test("applies decorate hooks to values and placeholders", () => {
		const byId = new Map([
			[emailId, reveal(emailId, "email", "tony@example.com")],
			[phoneId, reveal(phoneId, "phone", null, "2026-07-02T00:00:00.000Z")],
		]);

		expect(
			resolvePiiRevealTokens(`[[pii:${emailId}]] [[pii:${phoneId}]]`, byId, {
				value: (text) => `<value>${text}</value>`,
				placeholder: (text) => `<placeholder>${text}</placeholder>`,
			}),
		).toBe("<value>tony@example.com</value> <placeholder>[phone revoked]</placeholder>");
	});
});

describe("PII reveal resolver", () => {
	test("does not fetch when content has no tokens", async () => {
		let calls = 0;
		const resolver = createPiiRevealResolver(async () => {
			calls++;
			return response([reveal(emailId, "email", "tony@example.com")]);
		});

		expect(await resolver.resolve("plain text")).toBe("plain text");
		expect(calls).toBe(0);
	});

	test("caches a single fetch across messages", async () => {
		let calls = 0;
		const resolver = createPiiRevealResolver(async () => {
			calls++;
			return response([reveal(emailId, "email", "tony@example.com")]);
		});

		expect(await resolver.resolve(`one [[pii:${emailId}]]`)).toBe("one tony@example.com");
		expect(await resolver.resolve(`two [[pii:${emailId}]]`)).toBe("two tony@example.com");
		expect(calls).toBe(1);
	});

	test("shares an in-flight fetch across concurrent messages", async () => {
		let calls = 0;
		const resolver = createPiiRevealResolver(async () => {
			calls++;
			await Promise.resolve();
			return response([reveal(emailId, "email", "tony@example.com")]);
		});

		const results = await Promise.all([
			resolver.resolve(`one [[pii:${emailId}]]`),
			resolver.resolve(`two [[pii:${emailId}]]`),
		]);

		expect(results).toEqual(["one tony@example.com", "two tony@example.com"]);
		expect(calls).toBe(1);
	});

	test("refetches once for a new unknown id", async () => {
		let calls = 0;
		const resolver = createPiiRevealResolver(async () => {
			calls++;
			if (calls === 1) {
				return response([reveal(emailId, "email", "tony@example.com")]);
			}
			return response([reveal(emailId, "email", "tony@example.com"), reveal(phoneId, "phone", "555-0100")]);
		});

		expect(await resolver.resolve(`email [[pii:${emailId}]]`)).toBe("email tony@example.com");
		expect(await resolver.resolve(`phone [[pii:${phoneId}]]`)).toBe("phone 555-0100");
		expect(await resolver.resolve(`again [[pii:${phoneId}]]`)).toBe("again 555-0100");
		expect(calls).toBe(2);
	});

	test("does not repeatedly refetch an id that stays unknown", async () => {
		let calls = 0;
		const resolver = createPiiRevealResolver(async () => {
			calls++;
			return response([]);
		});

		expect(await resolver.resolve(`missing [[pii:${emailId}]]`)).toBe("missing [shared value revoked]");
		expect(await resolver.resolve(`still missing [[pii:${emailId}]]`)).toBe("still missing [shared value revoked]");
		expect(calls).toBe(2);
	});

	test("refetches once for a pending reveal id and not once per message", async () => {
		let calls = 0;
		const resolver = createPiiRevealResolver(async () => {
			calls++;
			return response([reveal(emailId, "email", null)]);
		});

		expect(await resolver.resolve(`pending [[pii:${emailId}]]`)).toBe("pending [shared email]");
		expect(calls).toBe(2);
		expect(await resolver.resolve(`still pending [[pii:${emailId}]]`)).toBe("still pending [shared email]");
		expect(calls).toBe(2);
	});

	test("falls back after fetch failure without fetching every message", async () => {
		let calls = 0;
		const resolver = createPiiRevealResolver(async () => {
			calls++;
			throw new Error("offline");
		});

		expect(await resolver.resolve(`email [[pii:${emailId}]]`)).toBe("email [shared value]");
		expect(await resolver.resolve(`again [[pii:${emailId}]]`)).toBe("again [shared value]");
		expect(await resolver.resolve(`new [[pii:${phoneId}]]`)).toBe("new [shared value]");
		expect(await resolver.resolve(`new again [[pii:${phoneId}]]`)).toBe("new again [shared value]");
		expect(calls).toBe(2);
	});
});
