import { HOSTED_MCP_SCOPES } from "@server/protocol/hosted-mcp";
import { API_BODY_LIMIT_BYTES } from "@server/protocol/limits";
import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	fetch: vi.fn<(request: Request) => Promise<Response>>(async () => new Response("authenticated MCP")),
	dispatch: vi.fn(async () => new Response("scoped RPC")),
	close: vi.fn(async () => {}),
	gateway: vi.fn(async () => new Response("gateway")),
	createGateway: vi.fn(),
	createCloud: vi.fn(),
	startWorker: vi.fn(() => async () => {}),
	events: {},
}));

vi.mock("./hosted-config", () => ({ hostedMcpConfig: undefined }));

vi.mock("./hosted-tool-server", () => ({
	createHostedMcpTools: () => ({
		fetch: mocks.fetch,
		dispatch: mocks.dispatch,
		close: mocks.close,
		events: mocks.events,
	}),
}));

vi.mock("./cloud-tool-server", () => ({
	createCloudMcpTools: (...input: unknown[]) => {
		mocks.createCloud(...input);

		return { fetch: mocks.fetch, events: mocks.events, close: mocks.close, gateway: mocks.gateway };
	},
}));

vi.mock("./hosted-agent-gateway", () => ({
	createHostedAgentGateway: (...input: unknown[]) => {
		mocks.createGateway(...input);

		return mocks.gateway;
	},
}));

vi.mock("./hosted-event-worker", () => ({ startHostedEventWorker: mocks.startWorker }));

import { createHostedRuntime, hostedRuntimeRoutes } from "./hosted-runtime";

const config = {
	issuer: "https://api.test/api/auth",
	resource: "https://mcp.test/mcp",
	jwksUrl: "https://api.test/api/auth/jwks",
	loginPage: "https://web.test/mcp/login",
	ownerApprovalPage: "https://web.test/mcp/authorize",
	consentPage: "https://web.test/mcp/authorize",
	events: { encryptionKey: "synthetic-runtime-test-encryption-key" },
};

beforeEach(() => vi.clearAllMocks());

test("disabled production composition fails closed with a structured error", async () => {
	const response = await hostedRuntimeRoutes.request("https://api.test/mcp");
	expect(response.status).toBe(503);
	expect(await response.json()).toEqual({ error: "hosted_mcp_disabled" });
	expect(mocks.startWorker).not.toHaveBeenCalled();
});

test("the runtime publishes the exact protected resource and configured issuer", async () => {
	const runtime = createHostedRuntime(config);
	const response = await runtime.routes.request("https://api.test/.well-known/oauth-protected-resource/mcp");
	expect(await response.json()).toEqual({
		resource: config.resource,
		authorization_servers: [config.issuer],
		scopes_supported: HOSTED_MCP_SCOPES,
	});
	expect(mocks.startWorker).not.toHaveBeenCalled();
});

test("MCP Host and Origin checks reject rebinding before token transport runs", async () => {
	const runtime = createHostedRuntime(config);

	for (const headers of [
		new Headers({ host: "attacker.test" }),
		new Headers({ host: "api.test", origin: "https://attacker.test" }),
	]) {
		const response = await runtime.routes.request("https://api.test/mcp", {
			method: "POST",
			headers: new Headers(headers),
		});

		expect(response.status).toBe(403);
	}

	expect(mocks.fetch).not.toHaveBeenCalled();
	expect((await runtime.routes.request("https://api.test/mcp", { headers: { host: "api.test" } })).status).toBe(200);
	expect(mocks.fetch).toHaveBeenCalledOnce();
});

test("oversized encoded MCP input is rejected before authentication or SDK parsing", async () => {
	const runtime = createHostedRuntime(config);

	const response = await runtime.routes.request("https://api.test/mcp", {
		method: "POST",
		headers: { host: "api.test", accept: "text/event-stream" },
		body: new Uint8Array(API_BODY_LIMIT_BYTES + 1),
	});

	expect(response.status).toBe(413);
	expect(mocks.fetch).not.toHaveBeenCalled();
});

test("the finite input deadline cancels a stalled stream without dispatch", async () => {
	const deadline = new AbortController();
	const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
	const cancel = vi.fn();
	const runtime = createHostedRuntime(config);

	const pending = runtime.routes.request(
		new Request("https://api.test/mcp", {
			method: "POST",
			headers: { host: "api.test", accept: "text/event-stream" },
			body: new ReadableStream({ cancel }),
			duplex: "half",
		} as RequestInit),
	);

	expect(timer).toHaveBeenCalledWith(30_000);
	deadline.abort();
	expect((await pending).status).toBe(408);
	expect(cancel).toHaveBeenCalledOnce();
	expect(mocks.fetch).not.toHaveBeenCalled();
	timer.mockRestore();
});

test("dispatch receives cancellation and cannot hold the HTTP response past the deadline", async () => {
	const deadline = new AbortController();
	const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
	mocks.fetch.mockImplementationOnce(async () => new Promise(() => {}));
	const runtime = createHostedRuntime(config);
	const pending = runtime.routes.request("https://api.test/mcp", { headers: { host: "api.test" } });
	await vi.waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce());
	deadline.abort();
	expect((await pending).status).toBe(408);
	expect(mocks.fetch.mock.calls[0]?.[0].signal.aborted).toBe(true);
	timer.mockRestore();
});

test("an established SSE listener survives the handshake deadline and stops on shutdown", async () => {
	const deadline = new AbortController();
	const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
	mocks.fetch.mockImplementationOnce(
		async () =>
			new Response(new ReadableStream(), {
				headers: { "content-type": "text/event-stream" },
			}),
	);
	const runtime = createHostedRuntime(config);

	const response = await runtime.routes.request("https://api.test/mcp", {
		headers: { host: "api.test", "mcp-method": "subscriptions/listen" },
	});

	expect(response.status).toBe(200);
	deadline.abort();
	const signal = mocks.fetch.mock.calls[0]?.[0].signal;
	expect(signal?.aborted).toBe(false);
	await runtime.close();
	expect(signal?.aborted).toBe(true);
	await response.body?.cancel();
	timer.mockRestore();
});

test("gateway RPC retains its verified scope ceiling and entrypoint owns worker lifecycle", async () => {
	const runtime = createHostedRuntime(config);
	expect(mocks.createGateway).toHaveBeenCalledExactlyOnceWith(config, mocks.dispatch);
	expect((await runtime.routes.request("https://api.test/api/mcp/agent/context")).status).toBe(200);
	expect(mocks.gateway).toHaveBeenCalledOnce();
	expect(mocks.startWorker).not.toHaveBeenCalled();
	const stop = runtime.start();
	expect(mocks.startWorker).toHaveBeenCalledExactlyOnceWith(mocks.events);
	await stop();
	await runtime.close();
	expect(mocks.close).toHaveBeenCalledOnce();
});

test("chat-agent mode keeps public actor resolution at the source and requires the private detector gateway", async () => {
	expect(() => createHostedRuntime({ ...config, chatAgents: true })).toThrow(
		"Cloud chat agents require a managed gateway",
	);

	const cloudConfig = {
		...config,
		chatAgents: true,
		gatewayUrl: "http://127.0.0.1:8080/",
		localGatewayKey: "k".repeat(32),
	};

	const runtime = createHostedRuntime(cloudConfig);

	const response = await runtime.routes.request("https://api.test/mcp", {
		method: "POST",
		headers: { host: "api.test" },
		body: "{}",
	});

	expect(await response.text()).toBe("authenticated MCP");
	expect(mocks.createCloud).toHaveBeenCalledExactlyOnceWith(cloudConfig);
	expect(mocks.createGateway).not.toHaveBeenCalled();
	await runtime.close();
});
