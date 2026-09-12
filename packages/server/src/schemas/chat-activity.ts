import { z } from "zod";

export const ChatActivityBatch = z.object({ chatIds: z.array(z.uuid()).min(1).max(100) });

export const ChatActivitySnapshot = z.object({
	data: z.array(z.object({ chatId: z.uuid(), cursor: z.string().nullable() })),
});

export type ChatActivityCursor = z.infer<typeof ChatActivitySnapshot>["data"][number];
