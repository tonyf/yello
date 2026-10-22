import { z } from "zod";

export const ConnectLinkTokenParams = z.strictObject({ token: z.string().min(1).max(64) });

export const ConnectLinkResponse = z.object({ url: z.url() });

export const ConnectLinkPreviewResponse = z.object({
	name: z.string(),
	username: z.string(),
	image: z.string().nullable(),
});

export const ConnectLinkAcceptResponse = z.object({ peerUserId: z.uuid(), alreadyConnected: z.boolean() });
