import {
	HOSTED_MCP_GATEWAY_KEY_HEADER,
	HOSTED_MCP_BINDING_HEADER,
	HOSTED_MCP_CAPABILITIES_HEADER,
	HOSTED_MCP_METHOD_HEADER,
} from "@server/protocol/hosted-mcp";

/** The configured private service is the only destination for public MCP credentials. */
export async function proxyManagedMcp(
	request: Request,
	gatewayUrl: string,
	resource: string,
	fetchFn: typeof fetch = fetch,
) {
	const target = new URL("/mcp", gatewayUrl);
	target.search = new URL(request.url).search;
	const headers = new Headers(request.headers);

	for (const name of [
		HOSTED_MCP_GATEWAY_KEY_HEADER,
		HOSTED_MCP_BINDING_HEADER,
		HOSTED_MCP_CAPABILITIES_HEADER,
		HOSTED_MCP_METHOD_HEADER,
		"connection",
		"content-length",
		"transfer-encoding",
	])
		headers.delete(name);
	headers.set("host", new URL(resource).host);

	try {
		const init: RequestInit & { duplex: "half" } = {
			method: request.method,
			headers,
			body: request.body,
			signal: request.signal,
			redirect: "manual",
			duplex: "half",
		};

		return await fetchFn(target, init);
	} catch {
		return Response.json(
			{ error: request.signal.aborted ? "mcp_request_cancelled" : "mcp_gateway_unavailable" },
			{ status: request.signal.aborted ? 408 : 503 },
		);
	}
}
