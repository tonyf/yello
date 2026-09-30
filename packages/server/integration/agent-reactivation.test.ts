import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
	AgentAuthClient,
	type AgentConnection,
	type ApprovalInfo,
	generateKeypair,
	type Keypair,
	signAgentJWT,
	signHostJWT,
	type Storage,
} from "@auth/agent";
import { makeSignature } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";

const databaseUrl = process.env.AGENT_BIND_TEST_DATABASE_URL;

if (!databaseUrl?.match(/\/yello_agent_bind_test(?:\?|$)/))
	throw new Error("AGENT_BIND_TEST_DATABASE_URL must target the dedicated yello_agent_bind_test database");

const baseUrl = "http://agent-reactivation.test";

const issuer = `${baseUrl}/api/auth`;

const authSecret = "agent-reactivation-integration-test-secret";

const userId = crypto.randomUUID();

const hostId = crypto.randomUUID();

/**
 * Agent Auth expires a runtime after agentSessionTTL and reactivates it
 * transparently on its next request. Reactivation must not rebuild the
 * runtime's grants: rebuilding them from the host's default capabilities
 * deleted every grant whenever that budget was empty, and widened a runtime
 * narrowed through `yello agent login --capability` up to the full budget.
 */
describe("reactivation preserves approved grants", () => {
	let auth: (typeof import("../src/features/auth/auth"))["auth"];
	let db: (typeof import("../src/db"))["db"];
	let dbPool: (typeof import("../src/db"))["dbPool"];
	let schema: typeof import("../src/db/schema");
	let capabilities: readonly string[];
	let hostKeypair: Keypair;

	beforeAll(async () => {
		process.env.DATABASE_URL = databaseUrl;
		process.env.BETTER_AUTH_URL = baseUrl;
		process.env.BETTER_AUTH_SECRET = authSecret;
		process.env.WEB_URL = baseUrl;
		({ db, dbPool } = await import("../src/db"));
		schema = await import("../src/db/schema");
		({ auth } = await import("../src/features/auth/auth"));
		({ DEFAULT_AGENT_CAPABILITIES: capabilities } = await import("../src/protocol/capabilities"));
		hostKeypair = await generateKeypair();
		const now = new Date();
		await db.insert(schema.user).values({
			id: userId,
			name: "Reactivation owner",
			username: `reactivation-${userId.slice(0, 8)}`,
			email: `${userId}@example.test`,
			emailVerified: true,
			createdAt: now,
			updatedAt: now,
		});
		await db.insert(schema.agentHost).values({
			id: hostId,
			name: "Reactivation host",
			userId,
			publicKey: JSON.stringify(hostKeypair.publicKey),
			kid: hostKeypair.publicKey.kid,
			// The budget a human authorized through POST /host/create.
			defaultCapabilities: JSON.stringify([...capabilities]),
			status: "active",
			createdAt: now,
			updatedAt: now,
		});
	});

	beforeEach(async () => {
		// Each test registers its own runtime. Clearing them isolates the tests, and
		// the grant rows go with them through the cascade.
		await db.delete(schema.agentAuth).where(eq(schema.agentAuth.hostId, hostId));
		await db
			.update(schema.agentHost)
			.set({
				status: "active",
				userId,
				defaultCapabilities: JSON.stringify([...capabilities]),
				registrationRequiresApproval: false,
			})
			.where(eq(schema.agentHost.id, hostId));
	});

	afterAll(async () => {
		if (!db) return;

		await db.delete(schema.agentHost).where(eq(schema.agentHost.id, hostId));
		await db.delete(schema.user).where(eq(schema.user.id, userId));
		await dbPool.close();
	});

	/** Register through the real endpoint so grants are created the way production creates them. */
	async function register(requested: readonly string[]) {
		const agentKeypair = await generateKeypair();

		const hostJwt = await signHostJWT({
			hostKeypair,
			agentPublicKey: agentKeypair.publicKey,
			audience: issuer,
			hostName: "Reactivation host",
		});

		const response = await auth.handler(
			new Request(`${issuer}/agent/register`, {
				method: "POST",
				headers: { authorization: `Bearer ${hostJwt}`, "content-type": "application/json" },
				body: JSON.stringify({
					name: "Reactivation runtime",
					mode: "delegated",
					host_name: "Reactivation host",
					capabilities: [...requested],
				}),
			}),
		);

		const body = await response.json();

		expect(response.status, JSON.stringify(body)).toBe(200);
		expect(body.status).toBe("active");

		return { agentId: body.agent_id as string, agentKeypair };
	}

	async function activeGrants(agentId: string) {
		const now = new Date();

		const grants = await db
			.select({
				capability: schema.agentCapabilityGrant.capability,
				status: schema.agentCapabilityGrant.status,
				expiresAt: schema.agentCapabilityGrant.expiresAt,
			})
			.from(schema.agentCapabilityGrant)
			.where(eq(schema.agentCapabilityGrant.agentId, agentId));

		return grants
			.filter((grant) => grant.status === "active" && (!grant.expiresAt || grant.expiresAt > now))
			.map((grant) => grant.capability)
			.sort();
	}

	/** Mark a legacy runtime expired, then request so transparent reactivation runs. */
	async function expireThenRequest(agentId: string, agentKeypair: Keypair, capability: string) {
		await db
			.update(schema.agentAuth)
			.set({ status: "expired", expiresAt: new Date(Date.now() - 60_000) })
			.where(eq(schema.agentAuth.id, agentId));

		const agentJwt = await signAgentJWT({
			agentKeypair,
			agentId,
			audience: issuer,
			capabilities: [capability],
		});

		const response = await auth.handler(
			new Request(`${issuer}/agent/session`, {
				method: "GET",
				headers: { authorization: `Bearer ${agentJwt}`, accept: "application/json" },
			}),
		);

		return response;
	}

	/**
	 * Expire the runtime, then call the explicit host-JWT reactivation route.
	 * That route returns early on an active runtime, so the status moves too;
	 * the transparent path accepts the expired status too.
	 */
	async function expireThenReactivate(agentId: string) {
		await db
			.update(schema.agentAuth)
			.set({ status: "expired", expiresAt: new Date(Date.now() - 60_000) })
			.where(eq(schema.agentAuth.id, agentId));

		const hostJwt = await signHostJWT({ hostKeypair, audience: issuer, hostName: "Reactivation host" });

		return auth.handler(
			new Request(`${issuer}/agent/reactivate`, {
				method: "POST",
				headers: { authorization: `Bearer ${hostJwt}`, "content-type": "application/json" },
				body: JSON.stringify({ agent_id: agentId }),
			}),
		);
	}

	test("an emptied host budget no longer deletes a live runtime's grants", async () => {
		const { agentId, agentKeypair } = await register(capabilities);

		expect(await activeGrants(agentId)).toEqual([...capabilities].sort());

		// Legacy hosts may already have an empty budget. Reactivation must not
		// rebuild grants from it.
		await db.update(schema.agentHost).set({ defaultCapabilities: "[]" }).where(eq(schema.agentHost.id, hostId));

		const response = await expireThenRequest(agentId, agentKeypair, "profile:read");

		expect(response.status).toBe(200);
		expect(await activeGrants(agentId)).toEqual([...capabilities].sort());
	}, 30_000);

	test("a runtime expired when its session ended reactivates on the resumed session's first request", async () => {
		const { agentId, agentKeypair } = await register(capabilities);
		// POST /api/agents/self/expire sets only the status; these runtimes carry no expiry timestamp.
		await db.update(schema.agentAuth).set({ status: "expired" }).where(eq(schema.agentAuth.id, agentId));

		const agentJwt = await signAgentJWT({ agentKeypair, agentId, audience: issuer, capabilities: ["profile:read"] });

		const response = await auth.handler(
			new Request(`${issuer}/agent/session`, {
				method: "GET",
				headers: { authorization: `Bearer ${agentJwt}`, accept: "application/json" },
			}),
		);

		expect(response.status).toBe(200);
		expect(await db.query.agentAuth.findFirst({ where: { id: { eq: agentId } } })).toMatchObject({
			status: "active",
		});
		expect(await activeGrants(agentId)).toEqual([...capabilities].sort());
	}, 30_000);

	async function requestGrant(agentId: string, agentKeypair: Keypair, capability = "events:subscribe") {
		const jwt = await signAgentJWT({ agentKeypair, agentId, audience: issuer });

		return auth.handler(
			new Request(`${issuer}/agent/request-capability`, {
				method: "POST",
				headers: { authorization: `Bearer ${jwt}`, "content-type": "application/json" },
				body: JSON.stringify({ capabilities: [capability] }),
			}),
		);
	}

	test("a current constrained event grant requires owner approval before broadening", async () => {
		const { agentId, agentKeypair } = await register(["events:subscribe"]);
		const constraints = JSON.stringify({ type: { eq: "gmail" } });
		await db
			.update(schema.agentCapabilityGrant)
			.set({ constraints, expiresAt: new Date(Date.now() + 60_000) })
			.where(eq(schema.agentCapabilityGrant.agentId, agentId));
		const response = await requestGrant(agentId, agentKeypair);
		const body = await response.json();

		expect(response.status, JSON.stringify(body)).toBe(200);
		expect(body).toMatchObject({ status: "pending", approval: { method: "device_authorization" } });

		const rows = await db
			.select()
			.from(schema.agentCapabilityGrant)
			.where(eq(schema.agentCapabilityGrant.agentId, agentId));

		expect(rows).toHaveLength(2);
		expect(rows).toContainEqual(expect.objectContaining({ status: "active", constraints }));
		expect(rows).toContainEqual(expect.objectContaining({ status: "pending", constraints: null }));
		expect(rows.some((row) => row.status === "active" && row.constraints === null)).toBe(false);
	}, 30_000);

	test("a constrained event grant appearing after an empty status read cannot be auto-approved", async () => {
		const { agentId, agentKeypair } = await register(["profile:read"]);
		const jwt = await signAgentJWT({ agentKeypair, agentId, audience: issuer });

		const status = await auth.handler(
			new Request(`${issuer}/agent/status`, { headers: { authorization: `Bearer ${jwt}` } }),
		);

		const snapshot = await status.json();

		expect(status.status).toBe(200);
		expect(
			snapshot.agent_capability_grants.some(
				(grant: { capability: string }) => grant.capability === "events:subscribe",
			),
		).toBe(false);
		await db.insert(schema.agentCapabilityGrant).values({
			agentId,
			capability: "events:subscribe",
			constraints: JSON.stringify({ type: { eq: "gmail" } }),
			status: "active",
			createdAt: new Date(),
			updatedAt: new Date(),
		});
		const response = await requestGrant(agentId, agentKeypair);
		const body = await response.json();

		expect(response.status, JSON.stringify(body)).toBe(200);
		expect(body.status).toBe("pending");

		const rows = await db
			.select()
			.from(schema.agentCapabilityGrant)
			.where(eq(schema.agentCapabilityGrant.agentId, agentId));

		expect(
			rows.some(
				(row) => row.status === "active" && row.capability === "events:subscribe" && row.constraints === null,
			),
		).toBe(false);
		expect(rows.some((row) => row.status === "revoked" || row.status === "denied")).toBe(false);
	}, 30_000);

	for (const decision of ["approve", "deny", "expire", "partial", "partial_inverse"] as const) {
		test(`the real SDK waits for exact constrained-event approval and observes ${decision}`, async () => {
			const { agentId, agentKeypair } = await register(["events:subscribe", "chats:read"]);
			await db
				.update(schema.agentCapabilityGrant)
				.set({ constraints: JSON.stringify({ type: { eq: "gmail" } }), createdAt: new Date(Date.now() + 60_000) })
				.where(
					and(
						eq(schema.agentCapabilityGrant.agentId, agentId),
						eq(schema.agentCapabilityGrant.capability, "events:subscribe"),
					),
				);

			let connection: AgentConnection = {
				agentId,
				agentKeypair,
				hostId,
				issuer,
				mode: "delegated",
				providerName: "Yello",
				capabilityGrants: [{ capability: "chats:read", status: "active" }],
				createdAt: Date.now(),
			};

			const configuration = await auth.api.getAgentConfiguration();

			const storage: Storage = {
				getHostIdentity: async () => ({ keypair: hostKeypair, createdAt: Date.now() }),
				setHostIdentity: async () => {},
				deleteHostIdentity: async () => {},
				getAgentConnection: async (id) => (id === agentId ? connection : null),
				setAgentConnection: async (_id, value) => {
					connection = value;
				},
				deleteAgentConnection: async () => {},
				listAgentConnections: async () => [connection],
				getProviderConfig: async () => configuration,
				setProviderConfig: async () => {},
				listProviderConfigs: async () => [configuration],
			};

			const announced = Promise.withResolvers<ApprovalInfo>();
			const polled = Promise.withResolvers<void>();
			let polls = 0;
			let settled = false;
			let approvalId: string | undefined;

			const client = new AgentAuthClient({
				storage,
				approvalTimeoutMs: 10_000,
				onApprovalRequired: (approval) => {
					approvalId = approval.device_code;
					announced.resolve(approval);
				},
				onApprovalStatusChange: () => {
					polls++;
					polled.resolve();
				},
				fetch: Object.assign(
					async (input: RequestInfo | URL, init?: RequestInit) => {
						const request = new Request(input, init);
						const response = await auth.handler(request);

						if (request.url.endsWith("/agent/request-capability") && response.ok) {
							const body = await response.json();

							// Only shorten the real provider's polling interval for this fixture.
							if (body.approval) body.approval.interval = 0.01;

							return Response.json(body, { status: response.status });
						}

						if (new URL(request.url).pathname.endsWith("/agent/status"))
							expect(new URL(request.url).searchParams.get("approval_id")).toBe(approvalId ?? null);

						return response;
					},
					{ preconnect: fetch.preconnect },
				),
			});

			if (decision === "partial" || decision === "partial_inverse")
				await db.update(schema.agentHost).set({ defaultCapabilities: "[]" }).where(eq(schema.agentHost.id, hostId));

			const pending = client
				.requestCapability({
					agentId,
					capabilities: ["partial", "partial_inverse"].includes(decision)
						? ["events:subscribe", "profile:read"]
						: ["events:subscribe"],
				})
				.then(
					(result) => {
						settled = true;

						return { result };
					},
					(error: unknown) => {
						settled = true;

						return { error };
					},
				);

			try {
				const approval = await announced.promise;
				await polled.promise;
				expect(polls).toBeGreaterThan(0);
				expect(settled).toBe(false);
				expect(connection.capabilityGrants).toEqual([{ capability: "chats:read", status: "active" }]);
				expect(approval.device_code).toBeString();

				if (decision === "expire") {
					await db
						.update(schema.approvalRequest)
						.set({ expiresAt: new Date(Date.now() - 1_000) })
						.where(eq(schema.approvalRequest.id, approval.device_code!));
				} else {
					const token = crypto.randomUUID();
					const now = new Date();
					await db.insert(schema.session).values({
						token,
						userId,
						createdAt: now,
						updatedAt: now,
						expiresAt: new Date(now.getTime() + 60_000),
					});

					const response = await auth.handler(
						new Request(`${issuer}/agent/approve-capability`, {
							method: "POST",
							headers: {
								cookie: `better-auth.session_token=${token}.${await makeSignature(token, authSecret)}`,
								origin: baseUrl,
								"content-type": "application/json",
							},
							body: JSON.stringify({
								agent_id: agentId,
								user_code: approval.user_code,
								action: ["partial", "partial_inverse"].includes(decision) ? "approve" : decision,
								capabilities: decision === "partial_inverse" ? ["profile:read"] : ["events:subscribe"],
							}),
						}),
					);

					expect(response.status, await response.text()).toBe(200);
				}

				const outcome = await pending;

				if (decision === "approve") {
					expect(outcome).toEqual({
						result: {
							granted: expect.arrayContaining(["events:subscribe", "chats:read"]),
							pending: [],
							denied: [],
						},
					});
					expect(connection.capabilityGrants).toEqual(
						expect.arrayContaining([
							expect.objectContaining({ capability: "events:subscribe", status: "active" }),
							expect.objectContaining({ capability: "chats:read", status: "active" }),
						]),
					);
					expect(
						await db.query.agentCapabilityGrant.findMany({ where: { agentId: { eq: agentId } } }),
					).toContainEqual(
						expect.objectContaining({ capability: "events:subscribe", status: "active", constraints: null }),
					);
				} else {
					expect(outcome).toMatchObject({
						error: { code: decision === "expire" ? "approval_timeout" : "agent_rejected" },
					});
					expect(connection.capabilityGrants).toEqual([{ capability: "chats:read", status: "active" }]);
					expect(
						await db.query.agentCapabilityGrant.findMany({ where: { agentId: { eq: agentId } } }),
					).not.toContainEqual(
						expect.objectContaining({
							capability: decision === "partial" ? "profile:read" : "events:subscribe",
							status: "active",
							constraints: null,
						}),
					);
				}
			} finally {
				client.destroy();
				await pending;
			}
		}, 30_000);
	}

	test("approval status lookup is scoped to the authenticated runtime and leaves ordinary status unchanged", async () => {
		const first = await register(["events:subscribe"]);
		await db
			.update(schema.agentCapabilityGrant)
			.set({ constraints: JSON.stringify({ type: { eq: "gmail" } }) })
			.where(eq(schema.agentCapabilityGrant.agentId, first.agentId));
		const request = await requestGrant(first.agentId, first.agentKeypair);
		const body = await request.json();
		const approvalId = body.approval.device_code as string;
		const other = await register(["profile:read"]);

		for (const [runtime, id, status] of [
			[first, approvalId, 200],
			[other, approvalId, 404],
			[first, crypto.randomUUID(), 404],
		] as const) {
			const jwt = await signAgentJWT({
				agentKeypair: runtime.agentKeypair,
				agentId: runtime.agentId,
				audience: issuer,
			});

			const response = await auth.handler(
				new Request(`${issuer}/agent/status?approval_id=${id}`, { headers: { authorization: `Bearer ${jwt}` } }),
			);

			expect(response.status, JSON.stringify(await response.clone().json())).toBe(status);

			if (status === 200)
				expect(await response.json()).toMatchObject({ status: "active", approval_status: "pending" });
		}

		const hostJwt = await signHostJWT({ hostKeypair, audience: issuer });

		const response = await auth.handler(
			new Request(`${issuer}/agent/status?agent_id=${first.agentId}`, {
				headers: { authorization: `Bearer ${hostJwt}` },
			}),
		);

		expect(response.status).toBe(200);
		expect(await response.json()).not.toHaveProperty("approval_status");
	}, 30_000);

	test("exact approval status uses provider constraint coverage and validates the request projection", async () => {
		const runtime = await register(["events:subscribe"]);
		await db
			.update(schema.agentCapabilityGrant)
			.set({ constraints: JSON.stringify({ type: { eq: "gmail" } }) })
			.where(eq(schema.agentCapabilityGrant.agentId, runtime.agentId));
		const response = await requestGrant(runtime.agentId, runtime.agentKeypair);
		const body = await response.json();
		const approvalId = body.approval.device_code as string;

		const query = async (capabilities: string, id = approvalId) => {
			const jwt = await signAgentJWT({
				agentKeypair: runtime.agentKeypair,
				agentId: runtime.agentId,
				audience: issuer,
			});

			const params = new URLSearchParams({ approval_capabilities: capabilities });

			if (id) params.set("approval_id", id);

			return auth.handler(
				new Request(`${issuer}/agent/status?${params}`, { headers: { authorization: `Bearer ${jwt}` } }),
			);
		};

		for (const constraints of [null, {}, { key: { eq: "meeting" } }, { type: { eq: "other" } }]) {
			const requested = constraints === null ? "events:subscribe" : { name: "events:subscribe", constraints };
			const broad = await query(JSON.stringify([requested]));
			expect(broad.status).toBe(200);
			expect(await broad.json()).toMatchObject({
				approval_status: "pending",
				approval_capability_grants: [{ capability: "events:subscribe", status: "pending" }],
			});
		}

		for (const constraints of [{ type: { eq: "gmail" } }, { type: { eq: "gmail" }, key: { eq: "meeting" } }]) {
			const covered = await query(JSON.stringify([{ name: "events:subscribe", constraints }]));
			expect(covered.status).toBe(200);
			expect(await covered.json()).toMatchObject({
				approval_capability_grants: [
					{ capability: "events:subscribe", status: "active", constraints: { type: { eq: "gmail" } } },
				],
			});
		}

		for (const invalid of ["not JSON", "{}", "[]", JSON.stringify(["unknown:capability"])])
			expect((await query(invalid)).status).toBe(400);
		expect((await query(JSON.stringify(["events:subscribe"]), "")).status).toBe(400);
		await db
			.update(schema.agentCapabilityGrant)
			.set({ constraints: "{}" })
			.where(eq(schema.agentCapabilityGrant.agentId, runtime.agentId));
		const empty = await query(JSON.stringify(["events:subscribe"]));
		expect(empty.status).toBe(200);
		expect(await empty.json()).toMatchObject({
			approval_capability_grants: [{ capability: "events:subscribe", status: "active", constraints: {} }],
		});
	}, 30_000);

	for (const constraints of [null, "{}"]) {
		test(`unrestricted event renewal retains its host budget behavior (${constraints})`, async () => {
			const { agentId, agentKeypair } = await register(["events:subscribe"]);
			await db
				.update(schema.agentCapabilityGrant)
				.set({ constraints })
				.where(eq(schema.agentCapabilityGrant.agentId, agentId));
			const response = await requestGrant(agentId, agentKeypair);

			expect(response.status).toBe(409);
			expect(new Set(await activeGrants(agentId))).toEqual(new Set(["events:subscribe"]));
		}, 30_000);
	}

	test("a mixed current event grant remains covered by its unrestricted row", async () => {
		const { agentId, agentKeypair } = await register(["events:subscribe"]);
		await db.insert(schema.agentCapabilityGrant).values({
			agentId,
			capability: "events:subscribe",
			constraints: JSON.stringify({ type: { eq: "gmail" } }),
			status: "active",
			createdAt: new Date(Date.now() + 1000),
			updatedAt: new Date(),
		});
		const response = await requestGrant(agentId, agentKeypair);

		expect(response.status).toBe(409);
		expect(await activeGrants(agentId)).toEqual(["events:subscribe", "events:subscribe"]);
	}, 30_000);

	test("expired constrained event grants can renew from the authorized host budget", async () => {
		const { agentId, agentKeypair } = await register(["events:subscribe"]);
		await db
			.update(schema.agentCapabilityGrant)
			.set({
				constraints: JSON.stringify({ type: { eq: "gmail" } }),
				expiresAt: new Date(Date.now() - 60_000),
			})
			.where(eq(schema.agentCapabilityGrant.agentId, agentId));
		const response = await requestGrant(agentId, agentKeypair);
		const body = await response.json();

		expect(response.status, JSON.stringify(body)).toBe(200);
		expect(body.status).toBe("active");
		expect(await activeGrants(agentId)).toEqual(["events:subscribe"]);
	}, 30_000);

	test("other capability renewal retains its existing host budget behavior", async () => {
		const { agentId, agentKeypair } = await register(["profile:read"]);
		await db
			.update(schema.agentCapabilityGrant)
			.set({ constraints: JSON.stringify({ example: { eq: "value" } }) })
			.where(eq(schema.agentCapabilityGrant.agentId, agentId));
		const response = await requestGrant(agentId, agentKeypair, "profile:read");
		const body = await response.json();

		expect(response.status, JSON.stringify(body)).toBe(200);
		expect(body.status).toBe("active");
	}, 30_000);

	test("closing registration keeps the host budget for existing runtimes", async () => {
		const narrowed = ["profile:read"];
		const { agentId, agentKeypair } = await register(narrowed);
		await db
			.update(schema.agentHost)
			.set({ registrationRequiresApproval: true })
			.where(eq(schema.agentHost.id, hostId));

		const secondKeypair = await generateKeypair();

		const hostJwt = await signHostJWT({
			hostKeypair,
			agentPublicKey: secondKeypair.publicKey,
			audience: issuer,
			hostName: "Reactivation host",
		});

		const registration = await auth.handler(
			new Request(`${issuer}/agent/register`, {
				method: "POST",
				headers: { authorization: `Bearer ${hostJwt}`, "content-type": "application/json" },
				body: JSON.stringify({
					name: "Second runtime",
					mode: "delegated",
					capabilities: ["profile:read"],
				}),
			}),
		);

		const registrationBody = await registration.json();

		expect(registration.status, JSON.stringify(registrationBody)).toBe(200);
		expect(registrationBody.status).toBe("pending");
		expect(registrationBody.agent_capability_grants).toMatchObject([
			{ capability: "profile:read", status: "pending" },
		]);

		const agentJwt = await signAgentJWT({
			agentKeypair,
			agentId,
			audience: issuer,
			capabilities: ["profile:read"],
		});

		const escalation = await auth.handler(
			new Request(`${issuer}/agent/request-capability`, {
				method: "POST",
				headers: { authorization: `Bearer ${agentJwt}`, "content-type": "application/json" },
				body: JSON.stringify({ capabilities: ["chats:list"] }),
			}),
		);

		const escalationBody = await escalation.json();

		expect(escalation.status, JSON.stringify(escalationBody)).toBe(200);
		expect(escalationBody.status).toBe("active");
		expect(await activeGrants(agentId)).toEqual(["chats:list", "profile:read"]);

		const token = crypto.randomUUID();
		const now = new Date();

		await db.insert(schema.session).values({
			token,
			userId,
			createdAt: now,
			updatedAt: now,
			expiresAt: new Date(now.getTime() + 60_000),
		});

		const hostAuthorization = await auth.handler(
			new Request(`${issuer}/host/create`, {
				method: "POST",
				headers: {
					cookie: `better-auth.session_token=${token}.${await makeSignature(token, authSecret)}`,
					origin: baseUrl,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					name: "Reactivation host",
					public_key: hostKeypair.publicKey,
					default_capabilities: [...capabilities],
				}),
			}),
		);

		const hostBody = await hostAuthorization.json();

		expect(hostAuthorization.status, JSON.stringify(hostBody)).toBe(200);
		expect(
			await db.query.agentHost.findFirst({
				where: { id: { eq: hostId } },
				columns: { registrationRequiresApproval: true },
			}),
		).toMatchObject({ registrationRequiresApproval: false });

		const reauthorized = await register(["profile:read"]);

		expect(await activeGrants(reauthorized.agentId)).toEqual(["profile:read"]);
	}, 30_000);

	test("reactivation does not widen a runtime narrowed through --capability", async () => {
		const narrowed = ["profile:read", "chats:read"];
		const { agentId, agentKeypair } = await register(narrowed);

		expect(await activeGrants(agentId)).toEqual([...narrowed].sort());

		const response = await expireThenRequest(agentId, agentKeypair, "chats:read");

		expect(response.status).toBe(200);
		expect(await activeGrants(agentId)).toEqual([...narrowed].sort());
	}, 30_000);

	test("a revoked grant stays revoked across reactivation", async () => {
		const { agentId, agentKeypair } = await register(capabilities);

		await db
			.update(schema.agentCapabilityGrant)
			.set({ status: "revoked", updatedAt: new Date() })
			.where(eq(schema.agentCapabilityGrant.agentId, agentId));

		const response = await expireThenRequest(agentId, agentKeypair, "profile:read");

		expect(response.status).toBe(200);
		expect(await activeGrants(agentId)).toEqual([]);
	}, 30_000);

	test("the explicit reactivate route keeps the grants of a linked host's runtime", async () => {
		const narrowed = ["profile:read", "chats:read"];
		const { agentId } = await register(narrowed);

		await db.update(schema.agentHost).set({ defaultCapabilities: "[]" }).where(eq(schema.agentHost.id, hostId));

		const response = await expireThenReactivate(agentId);
		const body = await response.json();

		expect(response.status, JSON.stringify(body)).toBe(200);
		expect(body.status).toBe("active");
		expect(await activeGrants(agentId)).toEqual([...narrowed].sort());
	}, 30_000);

	// Unreachable while the plugin runs delegated-only, but it pins the branch:
	// an approval screen lists the host budget, so approving must activate that
	// budget rather than silently restoring whatever the runtime held before.
	test("an unlinked host rewrites grants to the budget it asks approval for", async () => {
		const narrowed = ["profile:read", "chats:read"];
		const { agentId } = await register(narrowed);

		await db.update(schema.agentHost).set({ userId: null }).where(eq(schema.agentHost.id, hostId));

		const response = await expireThenReactivate(agentId);
		const body = await response.json();

		expect(response.status, JSON.stringify(body)).toBe(200);
		expect(body.status).toBe("pending");

		const pending = await db
			.select({ capability: schema.agentCapabilityGrant.capability, status: schema.agentCapabilityGrant.status })
			.from(schema.agentCapabilityGrant)
			.where(eq(schema.agentCapabilityGrant.agentId, agentId));

		expect(await activeGrants(agentId)).toEqual([]);
		expect(pending.map((grant) => grant.capability).sort()).toEqual([...capabilities].sort());
		expect(pending.every((grant) => grant.status === "pending")).toBe(true);
	}, 30_000);

	test("a revoked host still blocks reactivation", async () => {
		const { agentId, agentKeypair } = await register(capabilities);

		await db.update(schema.agentHost).set({ status: "revoked" }).where(eq(schema.agentHost.id, hostId));

		const response = await expireThenRequest(agentId, agentKeypair, "profile:read");

		// transparentReactivation refuses, so the runtime stays expired.
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({ error: "agent_expired" });
	}, 30_000);
});
