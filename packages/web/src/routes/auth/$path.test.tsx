import { beforeEach, expect, test, vi } from "vitest";

type RouteOptions = {
	validateSearch: (search: Record<string, unknown>) => { redirectTo?: string; reauthenticate?: boolean };
	beforeLoad: (context: {
		params: { path: string };
		search: { redirectTo?: string; reauthenticate?: boolean };
	}) => Promise<void>;
};

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), route: undefined as RouteOptions | undefined }));

vi.mock("@/lib/auth-client", () => ({ authClient: { getSession: mocks.getSession } }));

vi.mock("@/components/auth/auth", () => ({ Auth: () => null }));

vi.mock("@/components/wordmark", () => ({ Wordmark: () => null }));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: RouteOptions) => {
		mocks.route = options;

		return options;
	},
	Link: () => null,
	redirect: (options: { href: string }) => options,
}));

await import("./$path");

const destination = "/device/approve?agent_id=agent-1&code=ABCD-1234&profile=friends";

beforeEach(() => {
	vi.clearAllMocks();
	mocks.getSession.mockResolvedValue({ data: { user: { id: "owner" } } });
});

test("shows login for reauthentication even when the current session is valid", async () => {
	const route = mocks.route;

	if (!route) throw new Error("Missing auth route");
	const search = route.validateSearch({ redirectTo: destination, reauthenticate: true });
	expect(search).toEqual({ redirectTo: destination, reauthenticate: true });
	await expect(route.beforeLoad({ params: { path: "sign-in" }, search })).resolves.toBeUndefined();
	expect(mocks.getSession).not.toHaveBeenCalled();
});

test("keeps normal sign-in redirects for an already signed-in user", async () => {
	await expect(
		mocks.route?.beforeLoad({ params: { path: "sign-in" }, search: { redirectTo: destination } }),
	).rejects.toEqual({
		href: `/auth/redirect?redirectTo=${encodeURIComponent(destination)}`,
		replace: true,
	});
});

test("shows normal login for a signed-out user", async () => {
	mocks.getSession.mockResolvedValue({ data: null });
	await expect(
		mocks.route?.beforeLoad({ params: { path: "sign-in" }, search: { redirectTo: destination } }),
	).resolves.toBeUndefined();
});
