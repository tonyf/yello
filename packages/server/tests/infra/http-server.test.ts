import { describe, expect, it, vi } from "vitest";
import { configureStreamingRequestTimeout } from "../../src/infra/http-server";

describe("HTTP server streaming timeout", () => {
	it("disables Bun's idle timeout for SSE requests", () => {
		const timeout = vi.fn();
		const request = new Request("http://server.test/api/presence/events", {
			headers: { Accept: "application/json, text/event-stream; charset=utf-8" },
		});

		expect(configureStreamingRequestTimeout(request, { timeout })).toBe(true);
		expect(timeout).toHaveBeenCalledWith(request, 0);
	});

	it("keeps Bun's normal timeout for non-streaming requests", () => {
		const timeout = vi.fn();
		const request = new Request("http://server.test/api/chats", {
			headers: { Accept: "application/json" },
		});

		expect(configureStreamingRequestTimeout(request, { timeout })).toBe(false);
		expect(timeout).not.toHaveBeenCalled();
	});
});
