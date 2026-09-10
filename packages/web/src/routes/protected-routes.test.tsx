import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	guard: vi.fn(),
	routes: new Map<string, { beforeLoad: (context: { location: { href: string } }) => Promise<unknown> }>(),
}));

vi.mock("@/lib/auth/require-onboarded-session", () => ({ requireOnboardedSession: mocks.guard }));

vi.mock("@tanstack/react-router", async (original) => ({
	...(await original<typeof import("@tanstack/react-router")>()),
	createFileRoute:
		(path: string) => (options: { beforeLoad: (context: { location: { href: string } }) => Promise<unknown> }) => {
			mocks.routes.set(path, options);

			return options;
		},
}));

await import("./dashboard");

await import("./device/approve");

await import("./device/authorize");

await import("./invitations/$invitationId");

beforeEach(() => vi.clearAllMocks());

test.each(["/dashboard", "/device/approve", "/device/authorize", "/invitations/$invitationId"])(
	"%s awaits the shared onboarding guard",
	async (path) => {
		const route = mocks.routes.get(path);

		if (!route) throw new Error(`Missing route ${path}`);
		const rejection = new Error("Onboarding required");
		mocks.guard.mockRejectedValueOnce(rejection);
		await expect(route.beforeLoad({ location: { href: `${path}?return=123` } })).rejects.toBe(rejection);
		expect(mocks.guard).toHaveBeenCalledWith(`${path}?return=123`);
	},
);
