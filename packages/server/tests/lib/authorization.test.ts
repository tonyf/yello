import { beforeEach, describe, expect, test, vi } from "vitest";

type DbResult = unknown[];

let dbResults: DbResult[] = [];
let dbResultIndex = 0;

function pushDbResult(...results: DbResult[]) {
	dbResults.push(...results);
}

function nextDbResult(): DbResult {
	const result = dbResults[dbResultIndex] ?? [];
	dbResultIndex++;
	return result;
}

function createChainableMock(): Record<string, unknown> {
	const handler: ProxyHandler<() => unknown> = {
		get(_target, prop) {
			if (prop === "then") {
				const result = nextDbResult();
				return (resolve: (v: unknown) => void) => resolve(result);
			}
			return new Proxy(() => {}, handler);
		},
		apply() {
			return new Proxy(() => {}, handler);
		},
	};
	return new Proxy(() => {}, handler) as unknown as Record<string, unknown>;
}

const mockDb = {
	select: (...args: unknown[]) =>
		(createChainableMock() as Record<string, (...a: unknown[]) => unknown>).select(...args),
};

vi.mock("@/db", () => ({ db: mockDb }));

const { requireHumanUser, requireOrgAdmin, requireOrgMember } = await import("@/lib/authorization");

describe("authorization helpers", () => {
	beforeEach(() => {
		dbResults = [];
		dbResultIndex = 0;
	});

	test("requireHumanUser returns the matching membership", async () => {
		pushDbResult([{ role: "admin" }], [{ role: "agent" }], []);

		await expect(requireHumanUser("user-1", "org-1")).resolves.toEqual({ role: "admin" });
		await expect(requireHumanUser("agent-1", "org-1")).resolves.toEqual({ role: "agent" });
		await expect(requireHumanUser("missing", "org-1")).resolves.toBeNull();
	});

	test("requireOrgAdmin returns owner and admin memberships only", async () => {
		pushDbResult(
			[{ id: "member-owner", role: "owner" }],
			[{ id: "member-composite", role: "member,admin" }],
			[{ id: "member-user", role: "member" }],
			[],
		);

		await expect(requireOrgAdmin("owner-1", "org-1")).resolves.toEqual({ id: "member-owner", role: "owner" });
		await expect(requireOrgAdmin("admin-1", "org-1")).resolves.toEqual({
			id: "member-composite",
			role: "member,admin",
		});
		await expect(requireOrgAdmin("user-1", "org-1")).resolves.toBeNull();
		await expect(requireOrgAdmin("missing", "org-1")).resolves.toBeNull();
	});

	test("requireOrgMember returns any membership", async () => {
		pushDbResult([{ id: "member-1" }], []);

		await expect(requireOrgMember("user-1", "org-1")).resolves.toEqual({ id: "member-1" });
		await expect(requireOrgMember("missing", "org-1")).resolves.toBeNull();
	});
});
