import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";

let currentUser = { id: "human-1", name: "Human", email: "human@example.com" };
let dbResults: unknown[][] = [];
let dbResultIndex = 0;

function pushDbResult(...results: unknown[][]) {
	dbResults.push(...results);
}

function nextDbResult() {
	const result = dbResults[dbResultIndex] ?? [];
	dbResultIndex++;
	return result;
}

function createChainableMock() {
	let proxy: unknown;
	const handler: ProxyHandler<() => unknown> = {
		get(_target, prop) {
			if (prop === "then") {
				const result = nextDbResult();
				return (resolve: (value: unknown) => void) => resolve(result);
			}
			return (..._args: unknown[]) => proxy;
		},
		apply() {
			return proxy;
		},
	};
	proxy = new Proxy(() => {}, handler);
	return proxy;
}

const mockDb = {
	select: () => createChainableMock(),
	update: () => createChainableMock(),
};

const mockCanManageAgent = vi.fn<(...args: unknown[]) => Promise<boolean>>().mockResolvedValue(true);
const mockListManagedAgentUserIds = vi.fn<(...args: unknown[]) => Promise<string[]>>();
const mockResolveAgentOwnersMap = vi.fn<(...args: unknown[]) => Promise<Record<string, unknown>>>();
const mockGetOwnerHandle = vi.fn((owner: { type: string; username?: string; slug?: string }) =>
	owner.type === "user" ? owner.username : owner.slug,
);

vi.mock("@/db", () => ({ db: mockDb }));
vi.mock("dotenv/config", () => ({}));
vi.mock("@/lib/auth", () => ({
	requireAuth: vi.fn(async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", currentUser);
		await next();
	}),
}));
vi.mock("@/lib/agent-ownership", () => ({
	canManageAgent: (...args: unknown[]) => mockCanManageAgent(...args),
	getOwnerHandle: (...args: [{ type: string; username?: string; slug?: string }]) => mockGetOwnerHandle(...args),
	listManagedAgentUserIds: (...args: unknown[]) => mockListManagedAgentUserIds(...args),
	resolveAgentOwnersMap: (...args: unknown[]) => mockResolveAgentOwnersMap(...args),
}));
vi.mock("@/lib/validators", () => ({
	validationHook: (
		result: { success: boolean; issues?: ReadonlyArray<{ message: string }> },
		c: { json: (body: unknown, status: number) => Response },
	) => {
		if (!result.success) return c.json({ error: result.issues?.[0]?.message ?? "Validation failed" }, 400);
	},
}));
vi.mock("@/db/schema", () => {
	const table = (name: string, columns: string[]) => {
		const result: Record<string, unknown> = {};
		for (const column of columns) result[column] = { _column: `${name}.${column}` };
		return result;
	};
	return {
		deviceCode: table("deviceCode", ["id", "userCode", "status", "expiresAt", "clientId", "scope", "userId"]),
		user: table("user", ["id", "name", "email", "username", "role"]),
	};
});
vi.mock("drizzle-orm", () => ({
	and: (...args: unknown[]) => ({ args }),
	eq: (...args: unknown[]) => ({ args }),
	inArray: (...args: unknown[]) => ({ args }),
}));

const { default: deviceAuthRouter } = await import("@/api/device-auth");
const app = new Hono().route("/", deviceAuthRouter);

const pending = {
	id: "device-1",
	userCode: "ABCD1234",
	status: "pending",
	expiresAt: new Date("2099-01-01T00:00:00.000Z"),
	clientId: "cli",
	scope: "openid",
};

beforeEach(() => {
	dbResults = [];
	dbResultIndex = 0;
	currentUser = { id: "human-1", name: "Human", email: "human@example.com" };
	vi.clearAllMocks();
	mockListManagedAgentUserIds.mockResolvedValue(["agent-personal", "agent-org", "agent-missing"]);
	mockCanManageAgent.mockResolvedValue(true);
	mockResolveAgentOwnersMap.mockResolvedValue({
		"agent-personal": { type: "user", userId: "human-1", name: "Human", username: "human" },
		"agent-org": { type: "organization", organizationId: "org-1", name: "Acme", slug: "acme" },
	});
});

describe("device auth", () => {
	test("options includes owners and top-level ownerHandle", async () => {
		pushDbResult(
			[pending],
			[
				{ userId: "agent-personal", name: "Personal", username: "one" },
				{ userId: "agent-org", name: "Organization", username: "two" },
				{ userId: "agent-missing", name: "Unresolved", username: "three" },
			],
		);

		const res = await app.request("/options?userCode=ABCD-1234");
		const body = await res.json();

		expect(res.status).toBe(200);
		expect(
			body.manageableAgents.map((agent: { userId: string; ownerHandle: string | null }) => [
				agent.userId,
				agent.ownerHandle,
			]),
		).toEqual([
			["agent-personal", "human"],
			["agent-org", "acme"],
			["agent-missing", null],
		]);
		expect(body.manageableAgents[0].owner).toMatchObject({ type: "user" });
		expect(body.manageableAgents[1].owner).toMatchObject({ type: "organization" });
	});

	test("approves a selected managed agent", async () => {
		pushDbResult([pending], [{ userRole: "agent" }], []);

		const res = await app.request("/approve", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ userCode: "ABCD-1234", scope: { type: "agent", userId: "agent-org" } }),
		});

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ success: true });
		expect(mockCanManageAgent).toHaveBeenCalledWith("human-1", "agent-org");
	});

	test("rejects approval for an unmanaged agent", async () => {
		mockCanManageAgent.mockResolvedValue(false);
		pushDbResult([pending], [{ userRole: "agent" }]);

		const res = await app.request("/approve", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ userCode: "ABCD-1234", scope: { type: "agent", userId: "agent-org" } }),
		});

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "Only the agent's owner can approve logging in as this agent" });
	});
});
