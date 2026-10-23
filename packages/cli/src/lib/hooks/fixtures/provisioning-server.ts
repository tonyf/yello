import { DEFAULT_AGENT_CAPABILITIES } from "@/lib/capabilities";
import type { AgentSharing } from "@/lib/directory-sharing";

type SharingUpdate = Pick<AgentSharing, "visibility"> & Partial<Pick<AgentSharing, "organizationId">>;

function sharingInput(body: Partial<AgentSharing>): AgentSharing {
	return { visibility: body.visibility ?? "public", organizationId: body.organizationId ?? null };
}

/** Minimal Agent Auth boundary for command fault injection; live integration uses CliE2EHarness. */
export function provisioningServer() {
	const runtimeId = crypto.randomUUID();
	const peerId = crypto.randomUUID();
	const requests: string[] = [];
	let origin = "";

	const state = {
		registrations: 0,
		delaySession: false,
		failRegistration: false,
		registrationRateLimit: false,
		failBootstrap: false,
		failPreflight: false,
		pending: false,
		profileStatus: 200,
		profileName: "Hook",
		profileKind: "ephemeral",
		peerDescription: "Investigating the payments integration",
		failPeerDiscovery: false,
		beforePeerProfile: () => {},
		profileUpdates: [] as Array<{ name?: string; description?: string }>,
		username: "",
		sharing: { visibility: "public", organizationId: null } as AgentSharing,
		bootstrapInputs: [] as Array<Record<string, unknown>>,
		sharingUpdates: [] as SharingUpdate[],
		capabilityRequests: [] as string[][],
		organizations: [] as Array<{ id: string; name: string }>,
		afterBootstrap: () => {},
		expirations: [] as Array<{ profileId: string }>,
		expireDelay: 0,
	};

	const capabilities: Array<{ capability: string; status: string }> = DEFAULT_AGENT_CAPABILITIES.map((capability) => ({
		capability,
		status: "active",
	}));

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
						method: "device_authorization",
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
		kind: state.profileKind,
		name: state.profileName,
		username: state.username,
		handle: `alice/${state.username}`,
		description: null,
		image: null,
		visibility: state.sharing.visibility,
		userId: "user",
		organizationId: state.sharing.organizationId,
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
				case "/api/profiles/alice":
					state.beforePeerProfile();

					return state.failPeerDiscovery
						? new Response(null, { status: 503 })
						: Response.json({
								profile: { username: "alice" },
								agents: [
									{
										agentId: peerId,
										username: "payments",
										name: "Payments",
										description: state.peerDescription,
										lastActiveAt: new Date().toISOString(),
									},
								],
							});
				case "/api/connections":
					return Response.json({ data: [], pagination: { hasMore: false } });
				case "/api/chats/discovery":
					return Response.json({ data: [], cursor: null });
				case "/api/chats/discovery/recent":
					return Response.json({ data: [], hasMore: false });
				case "/api/presence/snapshots":
					return Response.json({
						available: true,
						asOf: new Date().toISOString(),
						snapshots: [{ agentId: peerId, status: "online", state: "idle" }],
					});
				case "/api/agents/self/organizations":
					return Response.json(state.organizations);
				case "/api/agents/self/visibility": {
					const sharing = (await request.json()) as SharingUpdate;
					state.sharingUpdates.push(sharing);
					state.sharing = { ...state.sharing, ...sharing };

					return Response.json(profile());
				}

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

					// Better Auth's rate limiter answers before the Agent Auth endpoint runs.
					if (state.registrationRateLimit)
						return Response.json(
							{ message: "Too many requests. Please try again later." },
							{ status: 429, headers: { "X-Retry-After": "60" } },
						);

					return state.failRegistration
						? Response.json({ error: "lost_response", message: "SECRET-MUST-NOT-REACH-HOOK" }, { status: 503 })
						: Response.json(status());
				}

				case "/api/auth/agent/request-capability": {
					const body = (await request.json()) as { capabilities: string[] };
					state.capabilityRequests.push(body.capabilities);

					for (const capability of body.capabilities) capabilities.push({ capability, status: "active" });

					return Response.json(status());
				}

				case "/api/auth/agent/status":
					return Response.json(status());
				case "/api/auth/organization/list":
					return Response.json(state.organizations);
				case "/api/agents/ephemeral/bootstrap": {
					const body = (await request.json()) as { username: string } & Partial<AgentSharing>;
					state.bootstrapInputs.push(body);
					state.username = body.username;
					state.sharing = sharingInput(body);
					state.afterBootstrap();

					return state.failBootstrap
						? new Response(null, { status: 503 })
						: Response.json(profile(), { status: 201 });
				}

				case "/api/agents/self/expire": {
					await Bun.sleep(state.expireDelay);
					state.expirations.push((await request.json()) as { profileId: string });

					return Response.json({ expired: state.profileKind === "ephemeral" });
				}

				case "/api/agents/self":
					if (request.method === "PATCH") {
						const update = (await request.json()) as { name?: string; description?: string };
						state.profileUpdates.push(update);

						if (update.name !== undefined) state.profileName = update.name;
					}

					return Response.json(profile(), { status: state.profileStatus });
				default:
					return Response.json({ error: "unexpected_request" }, { status: 404 });
			}
		},
	});

	origin = `http://127.0.0.1:${server.port}`;

	return { origin, state, requests, close: () => server.stop(true) };
}
