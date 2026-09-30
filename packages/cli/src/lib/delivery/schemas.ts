import { z } from "zod";

// One object rather than a union: tool input schemas cannot be a top-level anyOf.
const Batch = z.strictObject({
	chat: z.uuid().optional(),
	inbox: z.literal(true).optional(),
	batch: z.string(),
	receipt: z.string(),
});

const oneSource = (input: { chat?: string; inbox?: true }) => !input.chat !== !input.inbox;

export const ReadBatchInput = Batch.refine(oneSource, "Pass either chat or inbox.");

export const AcknowledgeBatchInput = Batch.extend({ reply: z.string().trim().min(1).optional() })
	.refine(oneSource, "Pass either chat or inbox.")
	.refine((input) => !input.reply || input.chat, "Only chat batches take a reply.");
