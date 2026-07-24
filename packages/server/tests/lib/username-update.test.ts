import { describe, expect, test, vi } from "vitest";

// username.ts imports @server/db for availability checks; decideUsernameUpdate itself is pure.
vi.mock("@server/db", () => ({ db: {} }));

import {
	decideUsernameUpdate,
	isHandleRegistryConflict,
	isValidUsername,
	normalizeUsername,
} from "@server/features/agents/username";

describe("decideUsernameUpdate", () => {
	test("passes through when the update does not touch username", () => {
		expect(decideUsernameUpdate(undefined, "alice")).toEqual({ kind: "skip" });
		expect(decideUsernameUpdate(undefined, null)).toEqual({ kind: "skip" });
	});

	test("allows setting a username when the user has none", () => {
		expect(decideUsernameUpdate("alice", null)).toEqual({ kind: "claim", username: "alice" });
		expect(decideUsernameUpdate("alice", undefined)).toEqual({ kind: "claim", username: "alice" });
		expect(decideUsernameUpdate("alice", "")).toEqual({ kind: "claim", username: "alice" });
	});

	test("normalizes the claimed username exactly like create", () => {
		expect(decideUsernameUpdate("  Alice Smith ", null)).toEqual({ kind: "claim", username: "alice-smith" });
		expect(decideUsernameUpdate("ALICE", null)).toEqual({ kind: "claim", username: "alice" });
	});

	test("treats setting the current username as a no-op", () => {
		expect(decideUsernameUpdate("alice", "alice")).toEqual({ kind: "noop", username: "alice" });
		// Case-insensitive: normalization lowercases before comparing.
		expect(decideUsernameUpdate("Alice", "alice")).toEqual({ kind: "noop", username: "alice" });
	});

	test("rejects changing an existing username", () => {
		expect(decideUsernameUpdate("bob", "alice")).toEqual({ kind: "immutable" });
		// Clearing an existing username is also a change.
		expect(decideUsernameUpdate(null, "alice")).toEqual({ kind: "immutable" });
		expect(decideUsernameUpdate("", "alice")).toEqual({ kind: "immutable" });
	});

	test("claims with invalid raw input normalize to a value the format check rejects", () => {
		// auth.ts validates claims with the same normalize + isValidUsername pipeline as create.
		const cleared = decideUsernameUpdate(null, null);
		expect(cleared).toEqual({ kind: "claim", username: "" });
		expect(isValidUsername("")).toBe(false);

		const tooShort = decideUsernameUpdate("ab!", null);
		expect(tooShort).toEqual({ kind: "claim", username: "ab" });
		expect(isValidUsername("ab")).toBe(false);
	});
});

describe("username normalization and format (shared create/update rules)", () => {
	test("normalizeUsername lowercases and collapses separators", () => {
		expect(normalizeUsername("  My Cool--Name!! ")).toBe("my-cool-name");
		expect(normalizeUsername("-leading-and-trailing-")).toBe("leading-and-trailing");
	});

	test("isValidUsername enforces lowercase letters, numbers, and hyphens with sane boundaries", () => {
		expect(isValidUsername("abc")).toBe(true);
		expect(isValidUsername("agent-42")).toBe(true);
		expect(isValidUsername("")).toBe(false);
		expect(isValidUsername("ab")).toBe(false);
		expect(isValidUsername("-abc")).toBe(false);
		expect(isValidUsername("abc-")).toBe(false);
		expect(isValidUsername("a".repeat(33))).toBe(false);
		expect(isValidUsername("UPPER")).toBe(false);
	});

	test("recognizes nested shared-handle unique violations", () => {
		expect(isHandleRegistryConflict({ cause: { code: "23505", constraint: "handle_registry_pkey" } })).toBe(true);
		expect(isHandleRegistryConflict({ code: "23505", constraint: "user_username_unique" })).toBe(false);
		expect(isHandleRegistryConflict(new Error("unrelated"))).toBe(false);
	});
});
