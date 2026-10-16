import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { getOAuthProviderState, type OAuthClaimExtensionInput } from "@better-auth/oauth-provider";
import { db } from "@server/db";
import { mcpAgentGrant } from "@server/db/schema";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, originCheckMiddleware, sessionMiddleware } from "better-auth/api";
import { jwt } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { resolveCloudConnectionPrincipal } from "./cloud-connection";
import { guardHostedOAuthCreation } from "./hosted-consent-adapter";
import { resolveHostedAgentPrincipal } from "./hosted-grants";
import { currentHostedOwnerFlow, findHostedOwnerSelection } from "./hosted-owner-flow";
import { HOSTED_MCP_SCOPES } from "./hosted-principal";
import { fetchHostedClientMetadata } from "./public-https";

export const HOSTED_OAUTH_DISABLED_PATHS = ["/token"] as const;

const claimsInputSchema = z.object({
	userId: z.uuid(),
	clientId: z.string().min(1).max(2048),
	sessionId: z.uuid(),
	grantId: z.uuid(),
});

async function hostedAccessTokenClaims(input: OAuthClaimExtensionInput, resource: string) {
	const selectors = claimsInputSchema.safeParse({
		userId: input.user?.id,
		clientId: input.client.clientId,
		sessionId: input.sessionId,
		grantId: input.referenceId,
	});

	if (!selectors.success || input.resources?.length !== 1 || input.resources[0] !== resource)
		throw new APIError("FORBIDDEN", { code: "hosted_token_binding_required" });

	const { userId, clientId, sessionId, grantId } = selectors.data;
	const [grant] = await db.select().from(mcpAgentGrant).where(eq(mcpAgentGrant.id, grantId));

	if (!grant?.authorizationKey || !input.scopes.every((scope) => grant.approvedScopes.includes(scope)))
		throw new APIError("FORBIDDEN", { code: "hosted_token_approval_required" });

	const principal = await (grant.connectionId ? resolveCloudConnectionPrincipal : resolveHostedAgentPrincipal)(
		{ sub: userId, client_id: clientId, sid: sessionId, mcp_grant: grantId, scope: input.scopes.join(" ") },
		resource,
	);

	if (!principal) throw new APIError("FORBIDDEN", { code: "hosted_token_authority_required" });

	if (!input.scopes.every((scope) => principal.consentedScopes.includes(scope)))
		throw new APIError("FORBIDDEN", { code: "hosted_token_consent_required" });

	return { mcp_grant: grantId };
}

/** Source composition; production mounting is handled with the complete hosted endpoint. */
export function createHostedOAuthPlugins(config: {
	issuer: string;
	resource: string;
	loginPage: string;
	ownerApprovalPage: string;
	consentPage: string;
}) {
	return [
		jwt({
			jwt: { issuer: config.issuer },
			jwks: { keyPairConfig: { alg: "EdDSA", crv: "Ed25519" } },
			disableSettingJwtHeader: true,
		}),
		mcp({
			resource: config.resource,
			loginPage: config.loginPage,
			consentPage: config.consentPage,
			scopes: [...HOSTED_MCP_SCOPES, "offline_access"],
			grantTypes: ["authorization_code", "refresh_token"],
			allowDynamicClientRegistration: false,
			allowUnauthenticatedClientRegistration: false,
			clientPrivileges: () => false,
			resourcePrivileges: () => false,
			postLogin: {
				page: config.ownerApprovalPage,
				shouldRedirect: async ({ user, session, scopes }) => {
					const flow = await currentHostedOwnerFlow(config.resource, scopes);

					return !(await findHostedOwnerSelection({ userId: user.id, sessionId: session.id }, flow));
				},
				consentReferenceId: async ({ user, session, scopes }) => {
					const flow = await currentHostedOwnerFlow(config.resource, scopes);

					const selected = await findHostedOwnerSelection(
						{ userId: user.id, sessionId: session.id },
						flow,
						scopes,
					);

					if (!selected) throw new APIError("FORBIDDEN", { code: "hosted_owner_selection_required" });

					return selected.id;
				},
			},
			extensions: [{ claims: { accessToken: (input) => hostedAccessTokenClaims(input, config.resource) } }],
		}),
		cimd({ metadataProfile: "mcp-2026-07-28", fetchClientMetadataResource: fetchHostedClientMetadata }),
		{
			id: "hosted-owner-flow",
			init: (context) => {
				if (!HOSTED_OAUTH_DISABLED_PATHS.every((path) => context.options.disabledPaths?.includes(path)))
					throw new Error("Hosted OAuth requires a disabled raw-token endpoint");

				return { context: { adapter: guardHostedOAuthCreation(context.adapter, context.options) } };
			},
			endpoints: {
				verifyHostedOwnerFlow: createAuthEndpoint.serverOnly(
					{
						method: "POST",
						body: z.object({ oauth_query: z.string().min(1).max(16_384) }),
						use: [originCheckMiddleware, sessionMiddleware],
					},
					async (ctx) => {
						const state = await getOAuthProviderState();

						if (!state?.signedQueryIssuedAt)
							throw new APIError("BAD_REQUEST", { code: "hosted_signed_flow_required" });

						return {
							owner: { userId: ctx.context.session.user.id, sessionId: ctx.context.session.session.id },
							flow: await currentHostedOwnerFlow(config.resource),
						};
					},
				),
			},
		} satisfies BetterAuthPlugin,
	] as const;
}
