import { API_KEY_SCOPES } from "@server/protocol/api-keys";
import { z } from "zod";

export const ApiKeyScope = z.enum(API_KEY_SCOPES);

export const ApiKeyMetadata = z.strictObject({ organizationId: z.uuid().nullable() });

export const CreateApiKeyBody = z.strictObject({
	name: z.string().trim().min(1).max(32),
	scopes: z.array(ApiKeyScope).min(1),
	organizationId: z.uuid().nullable(),
	expiresInDays: z.int().min(1).max(365).nullable(),
});

export const ApiKeyParams = z.strictObject({ keyId: z.uuid() });

// Response shapes are plain objects: an installed CLI or SDK parses them, so a field a newer
// server adds must be dropped rather than rejected.
export const ApiKeySummary = z.object({
	id: z.uuid(),
	name: z.string().nullable(),
	start: z.string().nullable(),
	scopes: z.array(ApiKeyScope),
	organizationId: z.uuid().nullable(),
	lastUsedAt: z.iso.datetime().nullable(),
	expiresAt: z.iso.datetime().nullable(),
	createdAt: z.iso.datetime(),
});

export const CreatedApiKey = ApiKeySummary.extend({ key: z.string() });

export const ApiKeyListResponse = z.object({ keys: z.array(ApiKeySummary) });
