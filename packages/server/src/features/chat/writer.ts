import { db } from "@server/db";
import { chatShareGrant, chatWriter } from "@server/db/schema";
import { markGrantRevealsDelivered } from "@server/features/data-sharing/grant-reveals";
import type { WriterProof } from "@server/protocol/directional";
import { extractPiiRevealTokenIds } from "@yellobook/privacy/policy";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { DirectionalError, type DirectionalStore } from "./directional-store";

/** Repair business reveal state only during an explicitly reviewed ownership transition. */
export async function recoverConfirmedReveals(store: DirectionalStore, agentId: string, tail: string) {
	const ids = new Set<string>();

	const flush = async () => {
		if (!ids.size) return;

		const active = await db
			.select({ id: chatShareGrant.id })
			.from(chatShareGrant)
			.where(
				and(
					inArray(chatShareGrant.id, [...ids]),
					eq(chatShareGrant.chatId, store.chatId),
					eq(chatShareGrant.fromAgentId, agentId),
					eq(chatShareGrant.toAgentId, store.peer(agentId).agentId),
					isNull(chatShareGrant.revokedAt),
				),
			);

		await markGrantRevealsDelivered(active.map((grant) => grant.id));
		ids.clear();
	};

	for await (const entry of store.scan(store.direction(agentId), "0", tail)) {
		if (entry.record?.type !== "chat.message") continue;

		for (const id of extractPiiRevealTokenIds(entry.record.message.content)) {
			ids.add(id);

			if (ids.size >= 500) await flush();
		}
	}

	await flush();
}

export async function requireCurrentWriter(store: DirectionalStore, agentId: string, input: WriterProof) {
	const [owner] = await db
		.select()
		.from(chatWriter)
		.where(and(eq(chatWriter.chatId, store.chatId), eq(chatWriter.agentId, agentId)));

	if (
		!owner ||
		owner.status !== "active" ||
		owner.ownerId !== input.ownerId ||
		owner.fencingToken !== input.fencingToken ||
		owner.generation !== input.generation ||
		store.direction(agentId).generation !== input.generation
	)
		throw new DirectionalError("writer_fenced", 403);
}
