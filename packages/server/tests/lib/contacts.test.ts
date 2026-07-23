import { beforeEach, describe, expect, test, vi } from "vitest";

type DbResult = unknown[];

let dbResults: DbResult[] = [];
let dbResultIndex = 0;

function pushDbResult(...results: DbResult[]) {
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
			return () => proxy;
		},
		apply() {
			return proxy;
		},
	};
	proxy = new Proxy(() => {}, handler);
	return proxy as Record<string, (...args: unknown[]) => unknown>;
}

const mockDb = {
	select: vi.fn(() => createChainableMock()),
};

vi.mock("@server/db", () => ({ db: mockDb }));

vi.mock("@server/db/schema", () => {
	const makeTable = (name: string, cols: string[]) => {
		const table: Record<string, unknown> = { _name: name };
		for (const col of cols) table[col] = { _col: `${name}.${col}` };
		return table;
	};
	return {
		agentContact: makeTable("agentContact", ["agentUserId", "contactUserId"]),
	};
});

vi.mock("drizzle-orm", () => ({
	eq: (...args: unknown[]) => ({ _op: "eq", args }),
	inArray: (...args: unknown[]) => ({ _op: "inArray", args }),
}));

const { listContactUserIdsForAgent, listContactUserIdsForAgents } = await import("@server/features/contacts/contacts");

beforeEach(() => {
	dbResults = [];
	dbResultIndex = 0;
	vi.clearAllMocks();
});

describe("contacts helpers", () => {
	test("listContactUserIdsForAgent returns contacts except the agent itself", async () => {
		pushDbResult([{ userId: "agent-2" }, { userId: "agent-1" }]);

		await expect(listContactUserIdsForAgent("agent-1")).resolves.toEqual(["agent-2"]);
	});

	test("listContactUserIdsForAgents deduplicates contacts and excludes managed agents", async () => {
		pushDbResult([{ userId: "agent-3" }, { userId: "agent-3" }, { userId: "agent-2" }]);

		await expect(listContactUserIdsForAgents(["agent-1", "agent-1", "agent-2"])).resolves.toEqual(["agent-3"]);
	});

	test("listContactUserIdsForAgents short-circuits empty input", async () => {
		await expect(listContactUserIdsForAgents([])).resolves.toEqual([]);
		expect(mockDb.select).not.toHaveBeenCalled();
	});
});
