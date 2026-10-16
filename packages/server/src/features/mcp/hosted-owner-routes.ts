import { OwnedAgentError } from "@server/features/agents/owned-agent-management";
import { type AuthenticatedAuthType, requireAuth, requireOwnerHuman } from "@server/features/auth/middleware";
import { isAPIError } from "better-auth/api";
import { Hono } from "hono";
import { validator } from "hono-openapi";
import { z } from "zod";
import { CloudContextError } from "./cloud-connection";
import { approveHostedOwnerSelection, type HostedFlowOwner, type HostedOwnerFlow } from "./hosted-owner-flow";
import { HOSTED_MCP_SCOPES } from "./hosted-principal";

type HostedOwnerAuth = {
	api: {
		verifyHostedOwnerFlow: (input: {
			headers: Headers;
			request: Request;
			asResponse: false;
			body: { oauth_query: string };
		}) => Promise<{ owner: HostedFlowOwner; flow: HostedOwnerFlow }>;
		oauth2Consent: (input: {
			headers: Headers;
			request: Request;
			asResponse: false;
			body: { oauth_query: string; accept: boolean; scope?: string };
		}) => Promise<{ redirect: boolean; url: string }>;
	};
};

const flowBody = z.object({ oauth_query: z.string().min(1).max(16_384) });

const approvalBody = flowBody
	.extend({
		profileId: z.uuid().optional(),
		createCloudAgent: z.strictObject({ name: z.string().trim().min(1).max(100) }).optional(),
		createChatAgents: z.literal(true).optional(),
		scopes: z.array(z.enum([...HOSTED_MCP_SCOPES, "offline_access"])).min(1),
	})
	.refine(
		(value) => [value.profileId, value.createCloudAgent, value.createChatAgents].filter(Boolean).length === 1,
		"Select one connection mode",
	);

const knownErrorStatus = z.union([z.literal(400), z.literal(401), z.literal(403), z.literal(404), z.literal(409)]);

/** Mount after normal authentication; hosted agent contexts fail the existing owner guard. */
export function createHostedOwnerRoutes(
	auth: HostedOwnerAuth,
	options: { managed: boolean; chatAgents?: boolean } = { managed: false },
) {
	return new Hono<{ Variables: AuthenticatedAuthType }>()
		.onError((error, c) => {
			if (error instanceof CloudContextError) return c.json({ error: error.code }, error.status);

			if (error instanceof OwnedAgentError)
				return c.json({ error: error.code, message: error.message }, error.status);

			if (isAPIError(error)) {
				const status = knownErrorStatus.safeParse(error.statusCode);

				if (status.success) return c.json({ error: error.body?.code ?? error.message }, status.data);
			}

			throw error;
		})
		.use("*", requireOwnerHuman)
		.use("*", requireAuth)
		.post("/prepare", validator("json", flowBody), async (c) => {
			const verified = await auth.api.verifyHostedOwnerFlow({
				headers: c.req.raw.headers,
				request: c.req.raw,
				asResponse: false,
				body: c.req.valid("json"),
			});

			if (verified.owner.userId !== c.get("user").id) return c.json({ error: "hosted_owner_mismatch" }, 403);

			return c.json({
				clientId: verified.flow.clientId,
				resource: verified.flow.resource,
				scopes: verified.flow.scopes,
				managed: options.managed,
				chatAgents: options.chatAgents === true,
			});
		})
		.post("/approve", validator("json", approvalBody), async (c) => {
			const body = c.req.valid("json");

			const verified = await auth.api.verifyHostedOwnerFlow({
				headers: c.req.raw.headers,
				request: c.req.raw,
				asResponse: false,
				body: { oauth_query: body.oauth_query },
			});

			if (verified.owner.userId !== c.get("user").id) return c.json({ error: "hosted_owner_mismatch" }, 403);

			const selection = body.createChatAgents
				? { createChatAgents: true as const }
				: (body.profileId ?? (body.createCloudAgent && { createCloudAgent: body.createCloudAgent }));

			if (body.createChatAgents && (!options.managed || !options.chatAgents))
				return c.json({ error: "hosted_cloud_unavailable" }, 403);

			if (options.chatAgents && !body.createChatAgents)
				return c.json({ error: "cloud_connection_consent_required" }, 403);

			if (body.createCloudAgent && !options.managed) return c.json({ error: "hosted_cloud_unavailable" }, 403);

			if (!selection) return c.json({ error: "hosted_agent_choice_required" }, 400);

			await approveHostedOwnerSelection(verified.owner, verified.flow, selection, body.scopes);

			return c.json(
				await auth.api.oauth2Consent({
					headers: c.req.raw.headers,
					request: c.req.raw,
					asResponse: false,
					body: { oauth_query: body.oauth_query, accept: true, scope: body.scopes.join(" ") },
				}),
			);
		})
		.post("/deny", validator("json", flowBody), async (c) => {
			const body = c.req.valid("json");

			const verified = await auth.api.verifyHostedOwnerFlow({
				headers: c.req.raw.headers,
				request: c.req.raw,
				asResponse: false,
				body,
			});

			if (verified.owner.userId !== c.get("user").id) return c.json({ error: "hosted_owner_mismatch" }, 403);

			return c.json(
				await auth.api.oauth2Consent({
					headers: c.req.raw.headers,
					request: c.req.raw,
					asResponse: false,
					body: { oauth_query: body.oauth_query, accept: false },
				}),
			);
		});
}
