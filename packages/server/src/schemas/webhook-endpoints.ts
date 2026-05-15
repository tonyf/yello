import * as v from "valibot";

export const ListWebhookEndpointsQuery = v.object({
	memberId: v.optional(v.string()),
	organizationId: v.optional(v.string()),
});

export const CreateWebhookEndpointBody = v.object({
	memberId: v.pipe(v.string(), v.nonEmpty("memberId is required")),
	url: v.pipe(v.string(), v.nonEmpty("url is required"), v.url("url must be a valid URL")),
	deliveryMode: v.optional(v.picklist(["webhook"])),
});

export const UpdateWebhookEndpointBody = v.object({
	url: v.optional(v.pipe(v.string(), v.nonEmpty("url is required"), v.url("url must be a valid URL"))),
	deliveryMode: v.optional(v.picklist(["webhook"])),
});

export const WebhookEndpointParam = v.object({
	endpointId: v.pipe(v.string(), v.nonEmpty("endpointId is required")),
});
