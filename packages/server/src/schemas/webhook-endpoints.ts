import { validateWebhookUrl } from "@server/features/webhooks/webhook-destination";
import * as v from "valibot";

const WebhookUrl = v.pipe(
	v.string(),
	v.nonEmpty("url is required"),
	v.url("url must be a valid URL"),
	v.check((url) => {
		try {
			validateWebhookUrl(url);
			return true;
		} catch {
			return false;
		}
	}, "url must use HTTPS and target a public host"),
);

export const ListWebhookEndpointsQuery = v.object({
	agentUserId: v.optional(v.string()),
});

export const CreateWebhookEndpointBody = v.object({
	agentUserId: v.pipe(v.string(), v.nonEmpty("agentUserId is required")),
	url: WebhookUrl,
	deliveryMode: v.optional(v.picklist(["webhook"])),
});

export const WebhookEndpointParam = v.object({
	endpointId: v.pipe(v.string(), v.nonEmpty("endpointId is required")),
});

export const WebhookEndpointResponse = v.looseObject({
	id: v.string(),
	yelloAgentUserId: v.string(),
	url: v.string(),
	deliveryMode: v.string(),
	status: v.string(),
	createdAt: v.string(),
	updatedAt: v.string(),
	revokedAt: v.optional(v.nullable(v.string())),
	signingSecret: v.optional(v.string()),
});

export const WebhookEndpointListResponse = v.array(WebhookEndpointResponse);
export const WebhookDeliveryAttemptsResponse = v.array(v.unknown());

export const WebhookDeliveryAttemptParam = v.object({
	endpointId: v.pipe(v.string(), v.nonEmpty("endpointId is required")),
	attemptId: v.pipe(v.string(), v.nonEmpty("attemptId is required")),
});

export const WebhookRetryResponse = v.object({
	requeued: v.literal(true),
});

export const WebhookSecretRotationResponse = v.object({
	id: v.string(),
	signingSecret: v.string(),
	updatedAt: v.string(),
});

export const WebhookRevocationResponse = v.looseObject({
	id: v.string(),
	revoked: v.boolean(),
	revokedAt: v.optional(v.string()),
});
