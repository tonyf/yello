import { z } from "zod";

export const ReadBatchInput = z.strictObject({ chat: z.uuid(), batch: z.string(), receipt: z.string() });

export const AcknowledgeBatchInput = ReadBatchInput.extend({ reply: z.string().trim().min(1).optional() });
