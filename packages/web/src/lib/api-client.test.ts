import { afterEach, describe, expect, test, vi } from "vitest";
import { ApiError, api, parseApiResponse } from "./api-client";

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();

vi.stubGlobal("fetch", fetchMock);

afterEach(() => fetchMock.mockReset());

describe("Hono RPC browser client", () => {
	test("uses browser credentials and returns the inferred response body", async () => {
		fetchMock.mockResolvedValue(
			new Response(JSON.stringify({ profile: { username: "alice" }, agents: [] }), {
				headers: { "content-type": "application/json" },
			}),
		);

		const profile = await parseApiResponse(api.profiles[":handle"].$get({ param: { handle: "alice" } }));

		expect(profile.profile.username).toBe("alice");
		expect(fetchMock).toHaveBeenCalledWith(
			"/api/profiles/alice",
			expect.objectContaining({ credentials: "include", method: "GET" }),
		);
	});

	test("converts non-success responses to structured ApiError values", async () => {
		fetchMock.mockResolvedValue(
			new Response(JSON.stringify({ error: "rate_limited", message: "Try again later", code: "slow_down" }), {
				status: 429,
				headers: {
					"content-type": "application/json",
					"retry-after": "12",
					"x-request-id": "request-123",
				},
			}),
		);

		const error = await parseApiResponse(api.profiles[":handle"].$get({ param: { handle: "alice" } })).catch(
			(cause: unknown) => cause,
		);

		expect(error).toBeInstanceOf(ApiError);
		expect(error).toMatchObject({
			message: "Try again later",
			status: 429,
			code: "slow_down",
			requestId: "request-123",
			retryAfterSeconds: 12,
		});
	});
});
