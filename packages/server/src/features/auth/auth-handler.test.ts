import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ handler: vi.fn(), identify: vi.fn() }));

vi.mock("./auth", () => ({ auth: { handler: mocks.handler } }));

vi.mock("./analytics", () => ({ identifyAnalyticsUser: mocks.identify }));

vi.mock("./username-reservations", () => ({ RESERVATION_COOKIE: "reservation" }));

import { handleAuthRequest } from "./auth-handler";

const userId = "10000000-0000-4000-8000-000000000001";

beforeEach(() => vi.resetAllMocks());

it("identifies an already-signed-in account from the authenticated response without altering it", async () => {
	const response = Response.json({ user: { id: userId }, session: { id: "existing-session" } });
	mocks.handler.mockResolvedValue(response);

	const request = new Request("http://localhost/api/auth/get-session?userId=untrusted", {
		headers: { cookie: "session=existing-session" },
	});

	expect(await handleAuthRequest(request)).toBe(response);
	expect(mocks.identify).toHaveBeenCalledExactlyOnceWith(userId);
	expect(await response.json()).toEqual({ user: { id: userId }, session: { id: "existing-session" } });
});

it.each([
	["get-session", null, 200],
	["get-session", { user: { id: userId } }, 401],
	["get-session", { user: { id: "invalid" } }, 200],
	["agent/session", { user: { id: userId } }, 200],
])("does not identify unauthenticated or unrelated responses: %s %j %i", async (path, body, status) => {
	mocks.handler.mockResolvedValue(Response.json(body, { status }));
	await handleAuthRequest(new Request(`http://localhost/api/auth/${path}`));
	expect(mocks.identify).not.toHaveBeenCalled();
});
