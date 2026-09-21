import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetchQuery: vi.fn(), legal: vi.fn() }));

vi.mock("./legal", async (original) => ({
	...(await original<typeof import("./legal")>()),
	ensureLegalAcceptance: mocks.legal,
}));

vi.mock("@/lib/query-client", () => ({ queryClient: { fetchQuery: mocks.fetchQuery } }));

vi.mock("@/lib/auth-client", () => ({ sessionQueryOptions: { queryKey: ["auth", "session"], staleTime: 30000 } }));

import { requireOnboardedSession } from "./require-onboarded-session";

beforeEach(() => vi.clearAllMocks());

test.each([
	{ name: "", username: "alice" },
	{ name: "Alice", username: null },
	{ name: "  ", username: "alice" },
	{ name: "Alice", username: "   " },
])("redirects incomplete profiles and preserves the full destination: %o", async (user) => {
	mocks.fetchQuery.mockResolvedValue({ data: { user } });
	await expect(requireOnboardedSession("/dashboard/chats?chat=123#latest")).rejects.toMatchObject({
		options: { href: "/onboarding?redirectTo=%2Fdashboard%2Fchats%3Fchat%3D123%23latest" },
	});
});

test("allows a complete saved profile without a separate completion flag", async () => {
	const session = { user: { name: "Alice", username: "alice" } };
	mocks.fetchQuery.mockResolvedValue({ data: session });
	await expect(requireOnboardedSession("/dashboard")).resolves.toBe(session);
	expect(mocks.fetchQuery).toHaveBeenCalledOnce();
});

test("checks a cached signed-out result again before redirecting to sign-in", async () => {
	mocks.fetchQuery.mockResolvedValue({ data: null });
	await expect(requireOnboardedSession("/device/authorize?user_code=ABC")).rejects.toMatchObject({
		options: { href: "/auth/redirect?redirectTo=%2Fdevice%2Fauthorize%3Fuser_code%3DABC" },
	});
	expect(mocks.fetchQuery).toHaveBeenLastCalledWith(expect.objectContaining({ staleTime: 0 }));
});

test("accepts a fresh sign-in after a cached signed-out result", async () => {
	const session = { user: { name: "Alice", username: "alice" } };
	mocks.fetchQuery.mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({ data: session });
	await expect(requireOnboardedSession("/dashboard")).resolves.toBe(session);
});

test("does not allow entry when session loading fails", async () => {
	mocks.fetchQuery.mockRejectedValue(new Error("Session unavailable"));
	await expect(requireOnboardedSession("/dashboard")).rejects.toThrow("Session unavailable");
});
