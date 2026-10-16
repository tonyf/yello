import type { DBAdapter } from "@better-auth/core/db/adapter";
import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
import type { BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import { and, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { lockCloudGrantParents } from "./cloud-connection";
import { lockHostedGrantParents } from "./hosted-grants";

const consentBinding = z.object({
	userId: z.uuid(),
	clientId: z.string(),
	referenceId: z.uuid(),
	scopes: z.array(z.string()),
	resources: z.array(z.string()).length(1),
	requestedUserInfoClaims: z.array(z.string()).optional(),
});

function sameValues(left: readonly string[] | null | undefined, right: readonly string[] | undefined) {
	return JSON.stringify([...(left ?? [])].sort()) === JSON.stringify([...(right ?? [])].sort());
}

function requireLiveAssertion(expiresAt: Date) {
	if (expiresAt.getTime() / 1_000 <= Math.floor(Date.now() / 1_000))
		throw new APIError("BAD_REQUEST", { error: "invalid_client", error_description: "client assertion has expired" });
}

/** Serialize consent on its grant and fence delayed assertion creation against expiry cleanup. */
export function guardHostedOAuthCreation(adapter: DBAdapter, options: BetterAuthOptions): DBAdapter {
	return {
		...adapter,
		create: async <T extends Record<string, unknown>, R = T>(params: {
			model: string;
			data: Omit<T, "id">;
			select?: string[];
			forceAllowId?: boolean;
		}): Promise<R> => {
			if (params.model === "oauthClientAssertion") {
				const expiresAt = z.date().parse(params.data.expiresAt);

				requireLiveAssertion(expiresAt);
				const created = await adapter.create<T, R>(params);

				requireLiveAssertion(expiresAt);

				return created;
			}

			if (params.model !== "oauthConsent") return adapter.create<T, R>(params);

			const input = consentBinding.safeParse(params.data);

			if (!input.success) throw new APIError("FORBIDDEN", { code: "hosted_consent_binding_required" });

			const consent = input.data;

			return db.transaction(async (tx) => {
				if (
					!(await lockHostedGrantParents(tx, consent.referenceId)) &&
					!(await lockCloudGrantParents(tx, consent.referenceId))
				)
					throw new APIError("FORBIDDEN", { code: "hosted_consent_approval_required" });

				const [grant] = await tx
					.select()
					.from(schema.mcpAgentGrant)
					.where(
						and(
							eq(schema.mcpAgentGrant.id, consent.referenceId),
							eq(schema.mcpAgentGrant.userId, consent.userId),
							eq(schema.mcpAgentGrant.clientId, consent.clientId),
							isNull(schema.mcpAgentGrant.revokedAt),
							gt(schema.mcpAgentGrant.expiresAt, new Date()),
						),
					)
					.for("update");

				if (
					!grant?.authorizationKey ||
					grant.resource !== consent.resources[0] ||
					!consent.scopes.every((scope) => grant.approvedScopes.includes(scope))
				)
					throw new APIError("FORBIDDEN", { code: "hosted_consent_approval_required" });

				const existing = await tx
					.select()
					.from(schema.oauthConsent)
					.where(
						and(
							eq(schema.oauthConsent.referenceId, grant.id),
							eq(schema.oauthConsent.userId, consent.userId),
							eq(schema.oauthConsent.clientId, consent.clientId),
						),
					)
					.limit(2);

				const transactional = drizzleAdapter(tx, { provider: "pg", schema })(options);

				if (existing.length === 0) return transactional.create<T, R>(params);

				const [stored] = existing;

				if (
					existing.length !== 1 ||
					!stored ||
					!sameValues(stored.scopes, consent.scopes) ||
					!sameValues(stored.resources, consent.resources) ||
					!sameValues(stored.requestedUserInfoClaims, consent.requestedUserInfoClaims)
				)
					throw new APIError("CONFLICT", { code: "hosted_consent_completion_conflict" });

				// Preserve the provider adapter's output transforms and optional projection.
				const result = await transactional.findOne<R>({
					model: params.model,
					where: [{ field: "id", value: stored.id }],
					select: params.select,
				});

				if (result === null) throw new APIError("CONFLICT", { code: "hosted_consent_completion_conflict" });

				return result;
			});
		},
	};
}
