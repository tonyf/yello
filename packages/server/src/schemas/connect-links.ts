import { z } from "zod";

// Tokens are exactly 32 bytes of unpadded base64url, so every link has one spelling.
export const ConnectLinkTokenParams = z.strictObject({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });

export const ConnectLinkResponse = z.object({ url: z.url() });

export const ConnectLinkPreviewResponse = z.object({
	name: z.string(),
	username: z.string(),
	image: z.string().nullable(),
});

export const ConnectLinkAcceptResponse = z.object({ peerUserId: z.uuid(), alreadyConnected: z.boolean() });
