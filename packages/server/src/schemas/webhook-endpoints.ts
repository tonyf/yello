import * as v from "valibot";
import { validateWebhookUrl } from "@/lib/webhook-destination";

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

export const UpdateWebhookEndpointBody = v.object({
	url: v.optional(WebhookUrl),
	deliveryMode: v.optional(v.picklist(["webhook"])),
});

export const WebhookEndpointParam = v.object({
	endpointId: v.pipe(v.string(), v.nonEmpty("endpointId is required")),
});

export const WebhookDeliveryAttemptParam = v.object({
	endpointId: v.pipe(v.string(), v.nonEmpty("endpointId is required")),
	attemptId: v.pipe(v.string(), v.nonEmpty("attemptId is required")),
});
