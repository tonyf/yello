import { DEFAULT_AGENT_CAPABILITIES } from "@/lib/capabilities";

/** Minimal Agent Auth boundary for command fault injection; live integration uses CliE2EHarness. */
export function provisioningServer() {
	const runtimeId = crypto.randomUUID();
	const requests: string[] = [];
	let origin = "";
	const state = {
		registrations: 0,
		delaySession: false,
		failRegistration: false,
		failBootstrap: false,
		failPreflight: false,
		pending: false,
		profileStatus: 200,
		username: "",
		afterBootstrap: () => {},
	};
	const capabilities = DEFAULT_AGENT_CAPABILITIES.map((capability) => ({ capability, status: "active" }));
	const status = () => ({
		agent_id: runtimeId,
		host_id: "host",
		name: "Hook",
		mode: "delegated",
		status: state.pending ? "pending" : "active",
		agent_capability_grants: capabilities,
		...(state.pending
			? {
					approval: {
						verification_uri: "https://test.example/approve",
						user_code: "test-only",
						expires_in: 600,
						interval: 600,
					},
				}
			: {}),
	});
	const profile = () => ({
		id: "profile-hook",
		kind: "ephemeral",
		name: "Hook",
		username: state.username,
		handle: `alice/${state.username}`,
		description: null,
		image: null,
		visibility: "private",
		userId: "user",
		organizationId: null,
		agentAuthId: runtimeId,
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
	});
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const path = new URL(request.url).pathname;
			requests.push(path);
			switch (path) {
				case "/.well-known/agent-configuration":
					return Response.json({
						version: "1",
						provider_name: "Yello",
						description: "fixture",
						issuer: `${origin}/api/auth`,
						algorithms: ["EdDSA"],
						modes: ["delegated"],
						approval_methods: ["device_authorization"],
						endpoints: { register: "/agent/register", status: "/agent/status" },
					});
				case "/api/auth/capability/list":
					return state.failPreflight
						? new Response(null, { status: 503 })
						: Response.json({
								capabilities: DEFAULT_AGENT_CAPABILITIES.map((name) => ({ name, description: name })),
								has_more: false,
							});
				case "/api/auth/get-session":
					if (state.delaySession)
						await new Promise((resolve) => request.signal.addEventListener("abort", resolve, { once: true }));
					return Response.json({
						session: { id: "human", userId: "user", expiresAt: new Date(Date.now() + 60000).toISOString() },
						user: { id: "user", username: "alice", name: "Alice" },
					});
				case "/api/auth/host/create":
					return Response.json({
						hostId: "host",
						status: "active",
						default_capabilities: DEFAULT_AGENT_CAPABILITIES,
					});
				case "/api/auth/agent/register": {
					state.registrations++;
					return state.failRegistration
						? Response.json({ error: "lost_response", message: "SECRET-MUST-NOT-REACH-HOOK" }, { status: 503 })
						: Response.json(status());
				}
				case "/api/auth/agent/status":
					return Response.json(status());
				case "/api/agents/ephemeral/bootstrap": {
					const body = (await request.json()) as { username: string };
					state.username = body.username;
					state.afterBootstrap();
					return state.failBootstrap
						? new Response(null, { status: 503 })
						: Response.json(profile(), { status: 201 });
				}
				case "/api/agents/self":
					return Response.json(profile(), { status: state.profileStatus });
				default:
					return Response.json({ error: "unexpected_request" }, { status: 404 });
			}
		},
	});
	origin = `http://127.0.0.1:${server.port}`;
	return { origin, state, requests, close: () => server.stop(true) };
}
