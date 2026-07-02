import { describe, expect, test, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/db/schema", () => ({}));

import {
	createSignupInviteToken,
	getSignupInviteExpiresAt,
	hashSignupInviteToken,
	isSignupInviteRequired,
	normalizeInviteEmail,
} from "@/lib/signup-invites";

describe("isSignupInviteRequired", () => {
	test("returns true when no value is set", () => {
		expect(isSignupInviteRequired(undefined)).toBe(true);
	});

	test("returns true for empty string", () => {
		expect(isSignupInviteRequired("")).toBe(true);
	});

	test("returns false for '0'", () => {
		expect(isSignupInviteRequired("0")).toBe(false);
	});

	test("returns false for 'false'", () => {
		expect(isSignupInviteRequired("false")).toBe(false);
	});

	test("returns false for 'no'", () => {
		expect(isSignupInviteRequired("no")).toBe(false);
	});

	test("returns false for 'off'", () => {
		expect(isSignupInviteRequired("off")).toBe(false);
	});

	test("is case-insensitive", () => {
		expect(isSignupInviteRequired("FALSE")).toBe(false);
		expect(isSignupInviteRequired("No")).toBe(false);
		expect(isSignupInviteRequired("OFF")).toBe(false);
	});

	test("trims whitespace", () => {
		expect(isSignupInviteRequired("  false  ")).toBe(false);
	});

	test("returns true for unrecognized values", () => {
		expect(isSignupInviteRequired("yes")).toBe(true);
		expect(isSignupInviteRequired("1")).toBe(true);
		expect(isSignupInviteRequired("true")).toBe(true);
	});
});

describe("normalizeInviteEmail", () => {
	test("lowercases the email", () => {
		expect(normalizeInviteEmail("Alice@Example.COM")).toBe("alice@example.com");
	});

	test("trims whitespace", () => {
		expect(normalizeInviteEmail("  alice@example.com  ")).toBe("alice@example.com");
	});
});

describe("createSignupInviteToken", () => {
	test("generates a base64url string", () => {
		const token = createSignupInviteToken();
		expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
		expect(token.length).toBeGreaterThan(20);
	});

	test("generates unique tokens", () => {
		const tokens = new Set(Array.from({ length: 10 }, () => createSignupInviteToken()));
		expect(tokens.size).toBe(10);
	});
});

describe("hashSignupInviteToken", () => {
	test("returns a hex string", () => {
		const hash = hashSignupInviteToken("test-token");
		expect(hash).toMatch(/^[0-9a-f]{64}$/);
	});

	test("is deterministic", () => {
		const hash1 = hashSignupInviteToken("abc");
		const hash2 = hashSignupInviteToken("abc");
		expect(hash1).toBe(hash2);
	});

	test("produces different hashes for different tokens", () => {
		const hash1 = hashSignupInviteToken("token-a");
		const hash2 = hashSignupInviteToken("token-b");
		expect(hash1).not.toBe(hash2);
	});
});

describe("getSignupInviteExpiresAt", () => {
	test("expires 14 days from the given date", () => {
		const now = new Date("2026-01-01T00:00:00Z");
		const expiresAt = getSignupInviteExpiresAt(now);
		expect(expiresAt.getTime() - now.getTime()).toBe(14 * 24 * 60 * 60 * 1000);
	});

	test("defaults to the current time", () => {
		const before = Date.now();
		const expiresAt = getSignupInviteExpiresAt();
		const after = Date.now();

		const fourteenDays = 14 * 24 * 60 * 60 * 1000;
		expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + fourteenDays);
		expect(expiresAt.getTime()).toBeLessThanOrEqual(after + fourteenDays);
	});
});
