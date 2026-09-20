import { PiiReport } from "@yellobook/privacy";
import { z } from "zod";

export const PrivacyRequest = z.strictObject({ id: z.uuid(), content: z.string().max(262144) });

export const PrivacyProgress = z.object({
	stage: z.enum(["loading", "downloading", "checking"]),
	percent: z.number().min(0).max(100).optional(),
	downloadedBytes: z.number().int().nonnegative().optional(),
});

export type PrivacyProgress = z.infer<typeof PrivacyProgress>;

export const PrivacyReply = z.discriminatedUnion("type", [
	z.object({ type: z.literal("progress"), id: z.uuid(), progress: PrivacyProgress }),
	z.object({ type: z.literal("result"), id: z.uuid(), report: PiiReport }),
	z.object({ type: z.literal("error"), id: z.uuid(), message: z.string() }),
]);

export type PrivacyReply = z.infer<typeof PrivacyReply>;

/** Only application-authored messages from this class may be shown after worker failure. */
export class PrivacyCheckError extends Error {}
