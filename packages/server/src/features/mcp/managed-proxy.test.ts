import { expect, test, vi } from "vitest";
import { proxyManagedMcp } from "./managed-proxy";

test("private forwarding preserves OAuth, proofs, MCP headers and streaming while removing caller handoff headers", async () => {
	const body = new ReadableStream({
		start(controller) {
			controller.enqueue(new TextEncoder().encode("data: {}\n\n"));
			controller.close();
		},
	});

	const fetchFn = Object.assign(
		vi.fn(async () => new Response(body, { headers: { "content-type": "text/event-stream" } })),
		{ preconnect: () => {} },
	);

	const request = new Request("https://yello.sh/mcp", {
		method: "POST",
		headers: {
			authorization: "DPoP synthetic",
			dpop: "synthetic-proof",
			"mcp-method": "subscriptions/listen",
			"x-yello-mcp-gateway-key": "untrusted",
			"x-yello-mcp-binding": "untrusted",
			"x-yello-mcp-original-method": "DELETE",
		},
		body: "{}",
	});

	const response = await proxyManagedMcp(request, "http://mcp.railway.internal:8080", "https://yello.sh/mcp", fetchFn);
	expect(await response.text()).toBe("data: {}\n\n");
	const [url, options] = fetchFn.mock.calls[0] as unknown as [URL, RequestInit];
	expect(url.href).toBe("http://mcp.railway.internal:8080/mcp");
	const headers = new Headers(options.headers);
	expect(headers.get("authorization")).toBe("DPoP synthetic");
	expect(headers.get("dpop")).toBe("synthetic-proof");
	expect(headers.get("host")).toBe("yello.sh");
	expect(headers.get("x-yello-mcp-gateway-key")).toBeNull();
	expect(headers.get("x-yello-mcp-binding")).toBeNull();
	expect(headers.get("x-yello-mcp-original-method")).toBeNull();
	expect(options.signal).toBe(request.signal);
	expect(options.redirect).toBe("manual");
});

test("an unavailable gateway fails closed without exposing internal diagnostics", async () => {
	const fetchFn = Object.assign(
		vi.fn(async () => {
			throw new Error("private credential detail");
		}),
		{ preconnect: () => {} },
	);

	const response = await proxyManagedMcp(
		new Request("https://yello.sh/mcp"),
		"http://mcp.railway.internal",
		"https://yello.sh/mcp",
		fetchFn,
	);

	expect(response.status).toBe(503);
	expect(await response.json()).toEqual({ error: "mcp_gateway_unavailable" });
});
