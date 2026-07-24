import { beforeEach, describe, expect, test, vi } from "vitest";

let dbResults: unknown[][] = [];
let dbResultIndex = 0;

function createChainableMock() {
	let proxy: unknown;
	const handler: ProxyHandler<() => unknown> = {
		get(_target, property) {
			if (property === "then") {
				const result = dbResults[dbResultIndex] ?? [];
				dbResultIndex += 1;
				return (resolve: (value: unknown) => void) => resolve(result);
			}
			return () => proxy;
		},
		apply() {
			return proxy;
		},
	};
	proxy = new Proxy(() => {}, handler);
	return proxy;
}

vi.mock("@server/db", () => ({ db: { select: () => createChainableMock() } }));
vi.mock("@server/db/schema", () => {
	const table = (name: string, columns: string[]) =>
		Object.fromEntries(columns.map((column) => [column, `${name}.${column}`]));
	return {
		agent: table("agent", ["id", "name", "status", "mode", "hostId"]),
		agentHost: table("agentHost", ["id", "name", "status"]),
		approvalRequest: table("approvalRequest", ["id", "agentId", "method", "status", "capabilities", "expiresAt"]),
		agentCapabilityGrant: table("agentCapabilityGrant", [
			"id",
			"agentId",
			"capability",
			"status",
			"reason",
			"constraints",
		]),
	};
});
vi.mock("drizzle-orm", () => ({
	and: (...args: unknown[]) => args,
	eq: (...args: unknown[]) => args,
}));
vi.mock("@server/features/auth/auth", () => ({
	auth: { handler: vi.fn() },
	YELLO_AGENT_CAPABILITY_SET: new Set(["profile:read", "chats:read"]),
}));

const { getPendingRuntime, validateCapabilityList } = await import("@server/features/agents/agent-runtimes");

beforeEach(() => {
	dbResults = [];
	dbResultIndex = 0;
});

describe("stored runtime capabilities", () => {
	test("filters retired names from pending approvals and existing grants", async () => {
		dbResults.push(
			[
				{
					authAgentId: "agent-1",
					name: "Runtime",
					status: "pending",
					mode: "delegated",
					authHostId: "host-1",
					hostName: "Host",
					hostStatus: "active",
				},
			],
			[
				{
					id: "approval-1",
					status: "pending",
					capabilities: "profile:read data:approve data:share",
					expiresAt: new Date(Date.now() + 60_000),
				},
			],
			[
				{ id: "grant-1", capability: "profile:read", status: "active", reason: null, constraints: null },
				{ id: "grant-retired", capability: "data:approve", status: "active", reason: null, constraints: null },
			],
		);

		const pending = await getPendingRuntime("agent-1");

		expect([...(pending?.requestedCapabilities ?? [])]).toEqual(["profile:read"]);
		expect(pending?.capabilities).toEqual([
			{ id: "grant-1", capability: "profile:read", status: "active", reason: null, constraints: null },
		]);
	});

	test("rejects retired capability names in new approval payloads", () => {
		expect(validateCapabilityList(["profile:read"])).toBeNull();
		expect(validateCapabilityList(["profile:read", "data:approve", "data:share"])).toEqual([
			"data:approve",
			"data:share",
		]);
	});
});
