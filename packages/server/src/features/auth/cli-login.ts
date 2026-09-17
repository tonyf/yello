import { db } from "@server/db";
import { user } from "@server/db/schema";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

/** Device codes are consumed at login; retain the milestone independently of session expiry. */
export async function recordCliLogin(session: { userId: string }, context: { path?: string; body?: unknown } | null) {
	if (context?.path !== "/device/token") return;
	const request = z.object({ client_id: z.literal("yello-cli") }).safeParse(context.body);

	if (!request.success) return;
	await db
		.update(user)
		.set({ cliLoggedInAt: new Date() })
		.where(and(eq(user.id, session.userId), isNull(user.cliLoggedInAt)));
}
