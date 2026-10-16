import { describe, expect, test } from "bun:test";
import { createHash, createHmac, randomBytes } from "node:crypto";
import {
	CLIENT_CAPABILITIES_META_KEY,
	CLIENT_INFO_META_KEY,
	PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { HOSTED_MCP_SCOPES } from "@yellobook/server/hosted-mcp";
import { hashPassword } from "better-auth/crypto";
import { z } from "zod";
import { createWebhookFixture } from "../../server/src/features/mcp/hosted-events.fixture";
import { createLocalMcpProcess } from "../../server/src/features/mcp/local-mcp.fixture";
import { roundTripMcpOAuthQuery } from "../../web/src/lib/mcp-oauth-query.fixture";
import { verifyDeliveredSignature } from "./support/chat-verification";
import { CliE2EHarness } from "./support/harness";
import { createHostedHttpsClient } from "./support/hosted-client";
import type { ServerInstance } from "./support/server";

const liveDescribe = process.env.YELLO_RUN_HOSTED_MCP_E2E === "1" ? describe : describe.skip;

const object = (value: unknown) => z.record(z.string(), z.unknown()).parse(value);

const string = (value: unknown) => z.string().min(1).parse(value);

async function document(response: Response, status = 200) {
	const text = await response.text();
	expect(response.status, text).toBe(status);

	return object(JSON.parse(text));
}

liveDescribe("hosted source OAuth, local inference, durable messages, and Events", () => {
	async function acceptance(managed: boolean, chatAgents = false) {
		const runtime = string(process.env.LOCAL_MCP_TEST_RUNTIME);
		const model = string(process.env.LOCAL_MCP_TEST_MODEL);
		const harness = await CliE2EHarness.start();
		let source: ServerInstance | undefined;
		let local: Awaited<ReturnType<typeof createLocalMcpProcess>> | undefined;
		let callback: Awaited<ReturnType<typeof createWebhookFixture>> | undefined;
		const notices: Record<string, unknown>[] = [];
		const signingSecret = randomBytes(32);
		const webhookSecret = `whsec_${signingSecret.toString("base64")}`;

		try {
			callback = await createWebhookFixture(async (request) => {
				const body = await request.text();
				const id = string(request.headers.get("webhook-id"));
				const timestamp = string(request.headers.get("webhook-timestamp"));
				expect(Math.abs(Date.now() / 1000 - Number(timestamp))).toBeLessThan(300);

				const expected = createHmac("sha256", signingSecret).update(`${id}.${timestamp}.${body}`).digest("base64");

				expect(string(request.headers.get("webhook-signature")).split(" ")).toContain(`v1,${expected}`);
				const payload = object(JSON.parse(body));

				if (payload.type === "verification") return Response.json({ challenge: payload.challenge });
				expect(request.headers.get("X-MCP-Subscription-Id")).toStartWith("sub_");
				notices.push(payload);

				return new Response(null, { status: 204 });
			});
			const resource = "https://local-mcp.test/mcp";
			const localGatewayKey = randomBytes(32).toString("base64url");
			local = await createLocalMcpProcess(
				resource,
				(api) => `${api}/api/auth`,
				async (request) => {
					if (!source) throw new Error("Source fixture is not ready");
					const url = new URL(request.url);

					return fetch(`${source.origin}${url.pathname}${url.search}`, {
						method: request.method,
						headers: request.headers,
						body: request.body ? await request.arrayBuffer() : undefined,
						redirect: "manual",
						signal: request.signal,
					});
				},
				{
					runtime,
					model,
					sha256: "eb71312b6b9370d0fe582e576b840567bb06603c4de241c6d899205d1b04dc81",
					bytes: 2817220096,
				},
				localGatewayKey,
				managed,
			);
			// A reused disposable database must not retain JWKS encrypted by a previous fixture's random secret.
			await harness.sql`DELETE FROM jwks`;
			source = await harness.hostedServer({
				authOrigin: local.apiOrigin,
				webOrigin: local.apiOrigin,
				resource,
				localGatewayKey,
				gatewayUrl: managed ? local.privateOrigin : undefined,
				chatAgents,
				certificatePath: local.certificatePath,
				callbackPort: callback.port,
				callbackCertificatePath: callback.certificatePath,
			});
			const https = createHostedHttpsClient(local.apiOrigin, local.certificatePath);

			if (managed) expect(await (await fetch(`${local.privateOrigin}/ready`)).json()).toEqual({ ready: true });

			const apiOrigin = local.apiOrigin;
			const issuer = `${local.apiOrigin}/api/auth`;
			const scopes = [...HOSTED_MCP_SCOPES, "offline_access"];
			const owner = harness.fixtures.alice;
			const password = "synthetic-hosted-acceptance-password-123";
			await harness.sql`INSERT INTO account (issuer, account_id, provider_id, user_id, password, created_at, updated_at)
				VALUES ('local:credential', ${owner.userId}, 'credential', ${owner.userId}, ${await hashPassword(password)}, now(), now())`;
			const hostId = `synthetic-host-${crypto.randomUUID()}`;
			await harness.sql`INSERT INTO agent_host (id, user_id, status, created_at, updated_at)
				VALUES (${hostId}, ${owner.userId}, 'active', now(), now())`;
			const actors = [];

			for (const name of ["sender", "receiver"]) {
				const runtimeId = crypto.randomUUID(),
					profileId = crypto.randomUUID();

				const username = `${name}-${harness.runId}`;
				await harness.sql`INSERT INTO agent_auth (id, user_id, host_id, name, public_key, status, mode, created_at, updated_at)
					VALUES (${runtimeId}, ${owner.userId}, ${hostId}, ${name}, 'synthetic-unused-key', 'active', 'delegated', now(), now())`;
				await harness.sql`INSERT INTO agent_profile (id, user_id, agent_auth_id, name, username, kind, visibility, created_at, updated_at)
					VALUES (${profileId}, ${owner.userId}, ${runtimeId}, ${name}, ${username}, 'persistent', 'private', now(), now())`;

				for (const scope of HOSTED_MCP_SCOPES.filter((scope) => scope !== "yello:events"))
					await harness.sql`INSERT INTO agent_capability_grant (agent_id, capability, granted_by, status, created_at, updated_at)
						VALUES (${runtimeId}, ${scope}, ${owner.userId}, 'active', now(), now())`;
				actors.push({ profileId, runtimeId, username });
			}

			let [sender, receiver] = actors;

			if (!sender || !receiver) throw new Error("Missing synthetic existing actors");
			const clientId = `https://client.test/${harness.runId}/client.json`;
			await harness.sql`INSERT INTO oauth_client (client_id, user_id, redirect_uris, scopes, token_endpoint_auth_method, require_pkce, grant_types)
				VALUES (${clientId}, ${owner.userId}, ${harness.sql.array(["https://client.test/callback"], "TEXT")}, ${harness.sql.array(scopes, "TEXT")}, 'none', true, ${harness.sql.array(["authorization_code", "refresh_token"], "TEXT")})`;
			await harness.sql`INSERT INTO oauth_client_resource (client_id, resource_id) VALUES (${clientId}, ${resource})`;
			const discovery = await document(await https("/.well-known/oauth-authorization-server/api/auth"));
			expect(discovery.issuer).toBe(issuer);
			expect(discovery.jwks_uri).toBe(`${issuer}/jwks`);
			const verifier = randomBytes(32).toString("base64url");

			const authorization = new URLSearchParams({
				client_id: clientId,
				redirect_uri: "https://client.test/callback",
				response_type: "code",
				code_challenge: createHash("sha256").update(verifier).digest("base64url"),
				code_challenge_method: "S256",
				resource,
				scope: scopes.join(" "),
				state: "00123+preserved-state",
				prompt: "login",
			});

			const started = await document(
				await https(`/api/auth/oauth2/authorize?${authorization}`, { headers: { accept: "application/json" } }),
			);

			const loginUrl = new URL(string(started.url));
			expect(loginUrl.pathname, loginUrl.href).toBe("/mcp/login");
			const signedQuery = loginUrl.search.slice(1);
			const roundTrips = roundTripMcpOAuthQuery(signedQuery);
			expect(roundTrips).toEqual(Array(8).fill(signedQuery));
			const oauth_query = string(roundTrips.at(-1));

			const signedIn = await https("/api/auth/sign-in/email", {
				method: "POST",
				headers: { origin: local.apiOrigin, "content-type": "application/json" },
				body: JSON.stringify({ email: owner.email, password }),
			});

			await document(signedIn.clone());

			const cookie = signedIn.headers
				.getSetCookie()
				.map((entry) => entry.split(";")[0])
				.join("; ");

			expect(cookie).toContain("__Secure-better-auth.session_token=");

			const ownerPost = (path: string, body: unknown) =>
				https(path, {
					method: "POST",
					headers: { origin: apiOrigin, cookie, "content-type": "application/json" },
					body: JSON.stringify(body),
				});

			const prepared = await document(await ownerPost("/api/mcp/owner/prepare", { oauth_query }));
			expect(prepared).toEqual({ clientId, resource, scopes, managed, chatAgents });

			const approved = await document(
				await ownerPost(
					"/api/mcp/owner/approve",
					chatAgents
						? { oauth_query, createChatAgents: true, scopes }
						: managed
							? { oauth_query, createCloudAgent: { name: "Managed acceptance" }, scopes }
							: { oauth_query, profileId: sender.profileId, scopes },
				),
			);

			const redirect = new URL(string(approved.url));
			expect(redirect.origin).toBe("https://client.test");
			expect(redirect.searchParams.get("state")).toBe("00123+preserved-state");

			const tokenRequest = (fields: Record<string, string>) =>
				https("/api/auth/oauth2/token", {
					method: "POST",
					headers: { "content-type": "application/x-www-form-urlencoded" },
					body: new URLSearchParams({ client_id: clientId, resource, ...fields }).toString(),
				});

			const tokens = await document(
				await tokenRequest({
					grant_type: "authorization_code",
					code: string(redirect.searchParams.get("code")),
					code_verifier: verifier,
					redirect_uri: "https://client.test/callback",
				}),
			);

			let bearer = string(tokens.access_token);

			const [grant] =
				await harness.sql`SELECT id, profile_id, runtime_id FROM mcp_agent_grant WHERE user_id = ${owner.userId}`;

			if (managed && !chatAgents) {
				const [profile] = await harness.sql`SELECT username FROM agent_profile WHERE id = ${grant.profile_id}`;
				sender = { profileId: grant.profile_id, runtimeId: grant.runtime_id, username: profile.username };
			}

			if (!chatAgents) {
				expect(grant.profile_id).toBe(sender.profileId);
				expect(grant.runtime_id).toBe(sender.runtimeId);
			} else {
				expect(grant.profile_id).toBeNull();
				expect(grant.runtime_id).toBeNull();
			}

			const localEndpoint = local;
			let cloudSession = "chat-a";

			const rpc = async (
				method: string,
				params: Record<string, unknown>,
				accessToken = bearer,
				target: "local" | "central" = "local",
			) => {
				const headers: Record<string, string> = {
					authorization: `Bearer ${accessToken}`,
					"content-type": "application/json",
					accept: "application/json",
					"Mcp-Method": method,
				};

				if (typeof params.name === "string") headers["Mcp-Name"] = params.name;

				const init = {
					method: "POST",
					headers,
					body: JSON.stringify({
						jsonrpc: "2.0",
						id: crypto.randomUUID(),
						method,
						params: {
							...params,
							_meta: {
								[PROTOCOL_VERSION_META_KEY]: "2026-07-28",
								"openai/session": cloudSession,
								[CLIENT_INFO_META_KEY]: { name: "source-acceptance", version: "1" },
								[CLIENT_CAPABILITIES_META_KEY]: { events: {} },
							},
						},
					}),
				} as const;

				return document(await (target === "local" && !managed ? localEndpoint.request(init) : https("/mcp", init)));
			};

			const tool = async (name: string, args: Record<string, unknown>) => {
				const response = await rpc("tools/call", { name, arguments: args });

				if (!response.result || !object(response.result).structuredContent)
					throw new Error(`Tool ${name}: ${JSON.stringify(response)}`);
				const structured = object(object(response.result).structuredContent);

				expect(structured.ok, JSON.stringify(structured)).toBe(true);

				return object(structured.data);
			};

			if (chatAgents) {
				const foreground = { mode: "foreground" };
				const a = await tool("ensure_chat_agent", { name: "Cloud A" });
				expect((await tool("ensure_chat_agent", { name: "Retry A" })).profile_id).toBe(a.profile_id);
				cloudSession = "chat-b";
				const b = await tool("ensure_chat_agent", { name: "Cloud B" });
				expect(b.profile_id).not.toBe(a.profile_id);

				const profiles =
					await harness.sql`SELECT id, username, agent_auth_id FROM agent_profile WHERE id IN (${string(a.profile_id)}, ${string(b.profile_id)})`;

				expect(profiles[0].agent_auth_id).not.toBe(profiles[1].agent_auth_id);
				const aProfile = profiles.find((p: { id: string }) => p.id === a.profile_id)!;
				cloudSession = "chat-a";

				const policy = await tool("configure_event_processing_policy", {
					instruction: "Reply once with a synthetic confirmation",
					reply_slots: 1,
				});

				await rpc("events/subscribe", {
					name: policy.event_name,
					arguments: policy.event_arguments,
					delivery: { mode: "webhook", url: "https://receiver.test/callback", secret: webhookSecret },
				});
				const context = await tool("get_context", { context: foreground });
				expect(context).toMatchObject({
					profile_id: a.profile_id,
					privacy: { content_writes: "ready", detection_location: "yello-cloud" },
				});
				cloudSession = "chat-b";
				const content = "Synthetic message: email alice@example.com.";

				const action = await tool("prepare_send_message", {
					peer_handle: `${owner.username}/${aProfile.username}`,
					content,
				});

				const sent = await tool("send_message", { action_id: action.action_id, content });
				expect(sent).toMatchObject({ profile_id: b.profile_id, state: "committed" });
				const chatId = string(sent.chat_id);
				await tool("preview_message", { context: foreground, chat_id: chatId, content });
				expect((await tool("send_message", { action_id: action.action_id, content })).request_id).toBe(
					action.request_id,
				);
				const noticeDeadline = Date.now() + 20_000;

				while (!notices.length && Date.now() < noticeDeadline) await Bun.sleep(100);
				expect(notices).toHaveLength(1);
				cloudSession = "event-execution-does-not-match-original-chat";
				const deliveryId = string(object(notices[0]).data && object(object(notices[0]).data).delivery_id);
				const event = await tool("read_message_event", { delivery_id: deliveryId });
				expect(event).toMatchObject({
					profile_id: a.profile_id,
					message: {
						fromAgentId: b.profile_id,
						toAgentId: a.profile_id,
						content: "Synthetic message: email [redacted email].",
					},
				});
				const eventContext = await tool("get_context", { context: { mode: "event", delivery_id: deliveryId } });
				expect(eventContext.profile_id).toBe(a.profile_id);

				const claim = await tool("claim_event_processing", {
					processing_id: event.processing_id,
					attempt_id: crypto.randomUUID(),
				});

				const reply = "Synthetic reply from the original agent.";

				const replyAction = await tool("prepare_event_send", {
					processing_id: event.processing_id,
					claim_id: claim.claim_id,
					fence: claim.fence,
					slot_id: object(z.array(z.unknown()).parse(object(event.policy).slots)[0]).id,
					content: reply,
				});

				const replied = await tool("send_message", {
					action_id: replyAction.action_id,
					content: reply,
					claim_id: claim.claim_id,
					fence: claim.fence,
				});

				expect(replied).toMatchObject({ profile_id: a.profile_id, state: "committed", chat_id: chatId });
				await tool("complete_event_processing", {
					processing_id: event.processing_id,
					claim_id: claim.claim_id,
					fence: claim.fence,
					outcome: "completed",
				});
				cloudSession = "chat-b";
				const history = await tool("read_chat", { context: foreground, chat_id: chatId });
				const records = z.array(z.unknown()).parse(history.data);
				expect(records).toHaveLength(2);
				const authors = records.map((r) => object(object(object(r).record).message).fromAgentId);
				expect(new Set(authors)).toEqual(new Set([a.profile_id, b.profile_id]));
				expect(JSON.stringify(records)).not.toContain("chat.receipt");
				cloudSession = "chat-a";
				expect((await tool("ensure_chat_agent", { name: "Reopened A" })).profile_id).toBe(a.profile_id);
				const catalog = object((await rpc("events/list", {})).result);
				expect(
					z
						.array(z.object({ name: z.string() }))
						.parse(catalog.events)
						.map((entry) => entry.name),
				).toEqual(["yello.message.received", "yello.event.available"]);
				const nativeRule = await tool("subscribe_events", { context: foreground, type: "cloud.owner.acceptance" });

				const attachment = {
					name: "yello.event.available",
					arguments: { binding_id: a.binding_id, subscription_id: nativeRule.id },
					delivery: { mode: "webhook", url: "https://receiver.test/callback", secret: webhookSecret },
				};

				const foreignRule = await rpc("events/subscribe", {
					...attachment,
					arguments: { ...attachment.arguments, binding_id: b.binding_id },
				});

				expect(foreignRule.error).toBeDefined();
				const attached = object((await rpc("events/subscribe", attachment)).result);
				expect(object((await rpc("events/subscribe", attachment)).result).id).toBe(attached.id);
				const { secret: _secret, ...unsubscribeDelivery } = attachment.delivery;
				await rpc("events/unsubscribe", {
					...attachment,
					arguments: { ...attachment.arguments, binding_id: b.binding_id },
					delivery: unsubscribeDelivery,
				});

				const [retainedAttachment] =
					await harness.sql`SELECT id, "scopeCeiling" FROM mcp_event_subscription WHERE id = ${string(attached.id)}`;

				expect(retainedAttachment.id).toBe(attached.id);

				const [inboxBefore] =
					await harness.sql`SELECT * FROM agent_event_inbox WHERE "agentId" = ${string(a.profile_id)}`;

				const ownerEvent = {
					id: crypto.randomUUID(),
					type: "cloud.owner.acceptance",
					key: "case:owner",
					payload: { synthetic: true },
				};

				await document(await ownerPost("/api/events/", { event: ownerEvent }));
				const ownerNoticeDeadline = Date.now() + 15_000;

				while (
					!notices.some((notice) => notice.name === "yello.event.available") &&
					Date.now() < ownerNoticeDeadline
				)
					await Bun.sleep(100);
				const ownerNotice = object(notices.find((notice) => notice.name === "yello.event.available"));
				const ownerData = object(ownerNotice.data);
				expect(ownerData).toMatchObject({
					agent_id: a.profile_id,
					binding_id: a.binding_id,
					subscription_id: nativeRule.id,
					context_delivery_id: ownerNotice.eventId,
				});
				expect(z.uuid().parse(ownerData.delivery_id)).toBeDefined();
				cloudSession = "owner-event-execution";
				const ownerContext = { mode: "event", delivery_id: ownerData.context_delivery_id };
				expect((await tool("get_context", { context: ownerContext })).profile_id).toBe(a.profile_id);
				expect(
					object((await tool("read_event", { context: ownerContext, delivery_id: ownerData.delivery_id })).event),
				).toMatchObject(ownerEvent);
				await harness.sql`UPDATE mcp_event_delivery SET status = 'failed', attempts = 6 WHERE id = ${string(ownerNotice.eventId)}`;
				expect((await tool("get_context", { context: ownerContext })).profile_id).toBe(a.profile_id);

				const ownerMutationResponse = await rpc("tools/call", {
					name: "subscribe_events",
					arguments: { context: ownerContext, type: "unapproved", key: null, instruction: null },
				});

				expect(ownerMutationResponse.error).toBeUndefined();
				const ownerMutation = object(object(ownerMutationResponse.result).structuredContent);

				expect(ownerMutation).toMatchObject({
					ok: false,
					error: { code: "cloud_event_effect_requires_approved_action" },
				});

				const [inboxAfter] =
					await harness.sql`SELECT * FROM agent_event_inbox WHERE "agentId" = ${string(a.profile_id)}`;

				expect(inboxAfter).toEqual(inboxBefore);
				await harness.sql`UPDATE mcp_event_subscription SET "scopeCeiling" = array['events:subscribe'] WHERE id = ${string(attached.id)}`;

				const narrowedOwner = object(
					(await rpc("tools/call", { name: "get_context", arguments: { context: ownerContext } })).result,
				);

				expect(narrowedOwner.isError).toBe(true);
				await harness.sql`UPDATE mcp_event_subscription SET "scopeCeiling" = ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(retainedAttachment.scopeCeiling)}::jsonb)) WHERE id = ${string(attached.id)}`;
				cloudSession = "chat-a";
				await tool("unsubscribe_events", { context: foreground, subscription_id: nativeRule.id });

				const removedOwner = object(
					(await rpc("tools/call", { name: "get_context", arguments: { context: ownerContext } })).result,
				);

				expect(removedOwner.isError).toBe(true);

				const narrowedTokens = await document(
					await tokenRequest({
						grant_type: "refresh_token",
						refresh_token: string(tokens.refresh_token),
						scope: "profile:read chats:read events:subscribe",
					}),
				);

				const narrowedCall = object(
					(
						await rpc(
							"tools/call",
							{
								name: "claim_event_processing",
								arguments: {
									processing_id: event.processing_id,
									attempt_id: crypto.randomUUID(),
								},
							},
							string(narrowedTokens.access_token),
						)
					).result,
				);

				expect(narrowedCall.isError).toBe(true);

				const challenges = z.array(z.string()).parse(object(narrowedCall._meta)["mcp/www_authenticate"]);
				expect(challenges.join(" ")).toContain("yello:events");
				expect(challenges.join(" ")).toContain("insufficient_scope");

				return;
			}

			const context = await tool("get_context", {});
			expect(object(context.agent).id).toBe(sender.profileId);
			expect(context.privacy).toMatchObject({ local_inference: !managed, content_writes: "ready" });
			const listed = object((await rpc("tools/list", {})).result);
			const toolList = z.array(z.object({ name: z.string() })).parse(listed.tools);
			expect(toolList).toHaveLength(managed ? 33 : 32);

			if (managed) {
				const identity = object(
					object((await rpc("tools/call", { name: "get_authenticated_profile", arguments: {} })).result)
						.structuredContent,
				);

				expect(identity.id).toBe(sender.profileId);
			}

			expect(toolList).toContainEqual({ name: "recover_delivery" });
			const advertised = object((await rpc("events/list", {})).result);
			expect(advertised.events).toHaveLength(1);
			const content = "Email Alice at alice@example.com.";
			const requestId = crypto.randomUUID();

			const sent = await harness.step("local detector and native fenced S2 append", () =>
				tool("send_message", {
					peer_handle: `${owner.username}/${receiver.username}`,
					content,
					request_id: requestId,
				}),
			);

			const chatId = string(sent.chat_id);
			expect(sent.request_id).toBe(requestId);

			const centralInputs = {
				send_message: { chat_id: chatId, content },
				preview_message: { chat_id: chatId, content },
				publish_swarm_post: { swarm_id: crypto.randomUUID(), body: content },
				save_swarm_brief: { swarm_id: crypto.randomUUID(), body: content, revision: 0 },
			};

			for (const [name, args] of managed ? [] : Object.entries(centralInputs)) {
				const result = object(
					object((await rpc("tools/call", { name, arguments: args }, bearer, "central")).result).structuredContent,
				);

				expect(result).toMatchObject({ ok: false, error: { code: "hosted_content_requires_local_detection" } });
			}

			const append = local.received.find(
				(request) => new URL(request.url).pathname === `/api/mcp/agent/api/chats/${chatId}/messages`,
			);

			if (!append) throw new Error("Missing actual local content dispatch");
			const message = object(object(await append.json()).message);
			expect(object(message.pii).spans).toContainEqual(expect.objectContaining({ category: "email" }));
			expect(object(message.pii).sha256).toBe(createHash("sha256").update(content).digest("hex"));
			const history = await tool("read_chat", { chat_id: chatId });
			const records = z.array(z.unknown()).parse(history.data);
			expect(records).toHaveLength(1);
			const delivered = object(object(object(records[0]).record).message);
			expect(delivered.content).toBe("Email Alice at [redacted email].");
			expect(delivered.contentSha256).toBe(
				createHash("sha256").update(string(delivered.content)).digest("base64url"),
			);
			expect(delivered.fromAgentId).toBe(sender.profileId);
			expect(verifyDeliveredSignature(delivered, source.chatSigningPublicJwk)).toBe(true);
			await tool("send_message", { chat_id: chatId, content, request_id: requestId });
			expect(z.array(z.unknown()).parse((await tool("read_chat", { chat_id: chatId })).data)).toHaveLength(1);
			await tool("preview_message", { chat_id: chatId, content });
			const createdSwarm = await tool("create_swarm", { name: `privacy-${harness.runId}` });
			const swarmId = string(object(createdSwarm.swarm).id);
			expect(object(createdSwarm.swarm).visibility).toBe("private");
			await tool("publish_swarm_post", { swarm_id: swarmId, body: content });
			await tool("save_swarm_brief", { swarm_id: swarmId, body: content, revision: 0 });

			for (const path of [`/swarms/${swarmId}/posts`, `/swarms/${swarmId}/brief`]) {
				const dispatched = local.received.find((request) => new URL(request.url).pathname.endsWith(path));

				if (!dispatched) throw new Error("Missing detected swarm write");
				const payload = object(await dispatched.json());
				expect(object(payload.pii).spans).toContainEqual(expect.objectContaining({ category: "email" }));
				expect(object(payload.pii).sha256).toBe(createHash("sha256").update(content).digest("hex"));
			}

			// The repeated send has a local receipt, but current native authority still gates it.
			await harness.sql`UPDATE agent_capability_grant SET status = 'revoked' WHERE agent_id = ${sender.runtimeId} AND capability = 'chats:send'`;

			const cachedDenied = object(
				object(
					(
						await rpc("tools/call", {
							name: "send_message",
							arguments: { chat_id: chatId, content, request_id: requestId },
						})
					).result,
				).structuredContent,
			);

			expect(cachedDenied).toMatchObject({ ok: false, error: { code: "hosted_request_scope_required" } });
			expect(z.array(z.unknown()).parse((await tool("read_chat", { chat_id: chatId })).data)).toHaveLength(1);
			await harness.sql`UPDATE agent_capability_grant SET status = 'active' WHERE agent_id = ${sender.runtimeId} AND capability = 'chats:send'`;

			const nativeRule = await tool("subscribe_events", {
				type: "source.acceptance",
				key: "job:*",
				instruction: null,
			});

			const subscriptionId = string(nativeRule.id);

			const inboxOwner = crypto.randomUUID(),
				fence = crypto.randomUUID();

			await harness.sql`UPDATE agent_event_inbox SET "ownerId" = ${inboxOwner}, "fencingToken" = ${fence}, context = 'native-owned-fixture', "leaseExpiresAt" = now() + interval '10 minutes' WHERE "agentId" = ${sender.profileId}`;

			const [inboxBefore] = await harness.sql`SELECT * FROM agent_event_inbox WHERE "agentId" = ${sender.profileId}`;

			const attached = await rpc("events/subscribe", {
				name: "yello.event.available",
				arguments: { subscription_id: subscriptionId },
				delivery: { mode: "webhook", url: "https://receiver.test/callback", secret: webhookSecret },
			});

			expect(object(attached.result).id).toStartWith("sub_");

			const event = {
				id: crypto.randomUUID(),
				type: "source.acceptance",
				key: "job:ready",
				payload: { private: "full payload is read through MCP" },
			};

			const publication = await document(await ownerPost("/api/events/", { event }));
			expect(publication.deliveries).toHaveLength(1);
			const noticeDeadline = Date.now() + 15_000;

			while (!notices.length && Date.now() < noticeDeadline) await Bun.sleep(100);
			expect(notices).toHaveLength(1);
			const notice = object(notices[0]);
			expect(notice.name).toBe("yello.event.available");
			expect(object(notice.data)).toEqual({
				agent_id: sender.profileId,
				subscription_id: subscriptionId,
				delivery_id: object(z.array(z.unknown()).parse(publication.deliveries)[0]).deliveryId,
			});
			expect(JSON.stringify(notice)).not.toContain("full payload");
			const record = await tool("read_event", { delivery_id: string(object(notice.data).delivery_id) });
			expect(object(record.event)).toMatchObject(event);

			const [inboxAfter] = await harness.sql`SELECT * FROM agent_event_inbox WHERE "agentId" = ${sender.profileId}`;

			expect(inboxAfter).toEqual(inboxBefore);

			const refreshed = await document(
				await tokenRequest({
					grant_type: "refresh_token",
					refresh_token: string(tokens.refresh_token),
					scope: "profile:read",
				}),
			);

			bearer = string(refreshed.access_token);
			const retained = await tool("get_context", {});
			expect(object(retained.agent).id).toBe(sender.profileId);
			expect(retained.scopes).toEqual(["profile:read"]);

			const narrowed = object(
				object((await rpc("tools/call", { name: "read_chat", arguments: { chat_id: chatId } })).result)
					.structuredContent,
			);

			expect(narrowed.ok).toBe(false);
			expect(narrowed.error).toMatchObject({ status: 403 });
			await harness.sql`UPDATE mcp_agent_grant SET revoked_at = now() WHERE id = ${grant.id}`;

			const rejected = await local.request({
				method: "POST",
				headers: { authorization: `Bearer ${bearer}` },
				body: "{}",
			});

			expect(rejected.status).toBe(403);

			const deniedRefresh = await document(
				await tokenRequest({ grant_type: "refresh_token", refresh_token: string(refreshed.refresh_token) }),
				403,
			);

			expect(deniedRefresh.code).toBe("hosted_token_authority_required");

			// A new native delivery makes the worker recheck the revoked grant before any callback.
			const afterRevocation = await document(
				await ownerPost("/api/events/", { event: { ...event, id: crypto.randomUUID() } }),
			);

			expect(afterRevocation.deliveries).toHaveLength(1);
			const pruneDeadline = Date.now() + 15_000;
			let remaining = 1;

			while (remaining && Date.now() < pruneDeadline) {
				const [count] =
					await harness.sql`SELECT count(*)::integer AS count FROM mcp_event_subscription WHERE "grantId" = ${grant.id}`;

				remaining = count.count;

				if (remaining) await Bun.sleep(100);
			}

			expect(remaining).toBe(0);
			expect(notices).toHaveLength(1);
			const stopped = await source.process.stop("SIGTERM");
			expect(stopped.exitCode, stopped.stderr).toBe(0);
		} catch (error) {
			throw new Error(`Hosted source acceptance failed\n${harness.diagnostics()}`, { cause: error });
		} finally {
			await harness.stop();
			await local?.close();
			await callback?.close();
		}
	}

	test("native source acceptance", () => acceptance(false), 300_000);
	test("managed source acceptance", () => acceptance(true), 300_000);
	test("per-chat cloud agent and original-agent event read/write acceptance", () => acceptance(true, true), 300_000);
});
