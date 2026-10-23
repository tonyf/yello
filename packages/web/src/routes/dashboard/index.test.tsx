import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetchQuery: vi.fn(), setup: (async () => undefined) as () => Promise<unknown> }));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: Record<string, unknown>) => options,
	redirect: (options: unknown) => ({ redirect: options }),
}));

vi.mock("@/lib/auth-client", () => ({ sessionQueryOptions: { queryKey: ["auth", "session"] } }));

vi.mock("@/lib/query-client", () => ({ queryClient: { fetchQuery: mocks.fetchQuery } }));

const { Route } = await import("./index");

const beforeLoad = (Route as unknown as { beforeLoad: () => Promise<never> }).beforeLoad;

const complete = { cliLoggedIn: true, hasAgent: true, hasPublicAgent: true, hasConnection: true };

beforeEach(() => {
	vi.clearAllMocks();
	mocks.fetchQuery.mockImplementation(async ({ queryKey }: { queryKey: unknown[] }) =>
		queryKey[0] === "auth" ? { data: { user: { id: "user-1" } } } : mocks.setup(),
	);
});

describe("dashboard landing", () => {
	test.each([
		[
			"opens Activity while setup is incomplete",
			async () => ({ ...complete, hasConnection: false }),
			"/dashboard/activity",
		],
		["opens Agents once setup is complete", async () => complete, "/dashboard/agents"],
		[
			"falls back to Agents when setup status fails",
			async () => Promise.reject(new Error("down")),
			"/dashboard/agents",
		],
	])("%s", async (_name, setup, to) => {
		mocks.setup = setup;

		await expect(beforeLoad()).rejects.toEqual({ redirect: { to } });
	});
});
