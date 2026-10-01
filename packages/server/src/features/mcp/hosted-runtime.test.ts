import { HOSTED_MCP_SCOPES } from "@server/protocol/hosted-mcp";
import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	fetch: vi.fn(async () => new Response("authenticated MCP")),
	dispatch: vi.fn(async () => new Response("scoped RPC")),
	close: vi.fn(async () => {}),
	gateway: vi.fn(async () => new Response("gateway")),
	createGateway: vi.fn(),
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

test("disabled production composition mounts no hosted route", async () => {
	expect((await hostedRuntimeRoutes.request("https://api.test/mcp")).status).toBe(404);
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

	for (const headers of [{ host: "attacker.test" }, { host: "api.test", origin: "https://attacker.test" }]) {
		const response = await runtime.routes.request("https://api.test/mcp", { method: "POST", headers });
		expect(response.status).toBe(403);
	}

	expect(mocks.fetch).not.toHaveBeenCalled();
	expect((await runtime.routes.request("https://api.test/mcp", { headers: { host: "api.test" } })).status).toBe(200);
	expect(mocks.fetch).toHaveBeenCalledOnce();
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
