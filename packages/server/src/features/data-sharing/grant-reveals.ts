import { type DbTransaction, db } from "@server/db";
import * as schema from "@server/db/schema";
import { encryptSecret } from "@server/infra/secret-encryption";
import { and, inArray, isNull, sql } from "drizzle-orm";

const PENDING_REVEAL_PREFIX = "pending:";

export function grantRevealIsPending(encryptedValue: string | null) {
	return encryptedValue?.startsWith(PENDING_REVEAL_PREFIX) === true;
}

export async function persistGrantReveals(
	reveals: Array<{
		grantId: string;
		value: string;
	}>,
	transaction?: DbTransaction,
) {
	const database = transaction ?? db;
	const unique = [...new Map(reveals.map((reveal) => [reveal.grantId, reveal])).values()];

	if (!unique.length) {
		return;
	}

	const encrypted = await Promise.all(
		unique.map(async (reveal) => ({
			grantId: reveal.grantId,
			encryptedValue: `${PENDING_REVEAL_PREFIX}${await encryptSecret(reveal.value)}`,
		})),
	);

	const updated = await database
		.update(schema.chatShareGrant)
		.set({
			encryptedValue: sql<string>`
				case ${schema.chatShareGrant.id}
					${sql.join(
						encrypted.map(
							(reveal) => sql`
								when ${reveal.grantId}
								then ${reveal.encryptedValue}
							`,
						),
						sql` `,
					)}
				end
			`,
		})
		.where(
			and(
				inArray(
					schema.chatShareGrant.id,
					encrypted.map((reveal) => reveal.grantId),
				),
				isNull(schema.chatShareGrant.revokedAt),
				isNull(schema.chatShareGrant.encryptedValue),
			),
		)
		.returning({
			id: schema.chatShareGrant.id,
		});

	/*
	 * Rows not updated may simply be retries where ciphertext
	 * was already persisted. Make sure every unresolved grant
	 * still exists, is active, and has ciphertext.
	 */
	const updatedIds = new Set(updated.map((row) => row.id));

	const unresolvedIds = encrypted.map((reveal) => reveal.grantId).filter((id) => !updatedIds.has(id));

	if (!unresolvedIds.length) {
		return;
	}

	const existing = await database
		.select({
			id: schema.chatShareGrant.id,
			encryptedValue: schema.chatShareGrant.encryptedValue,
		})
		.from(schema.chatShareGrant)
		.where(and(inArray(schema.chatShareGrant.id, unresolvedIds), isNull(schema.chatShareGrant.revokedAt)));

	if (existing.length !== unresolvedIds.length || existing.some((grant) => !grant.encryptedValue)) {
		throw new Error("Approved PII grant is no longer active");
	}
}

/**
 * Returns ciphertext the sender is allowed to decrypt.
 *
 * The sender retains access regardless of delivery or revocation state.
 */
export function getSenderGrantCiphertext(encryptedValue: string | null): string | null {
	if (!encryptedValue) {
		return null;
	}

	return encryptedValue.startsWith(PENDING_REVEAL_PREFIX)
		? encryptedValue.slice(PENDING_REVEAL_PREFIX.length)
		: encryptedValue;
}

/**
 * Returns ciphertext the recipient is currently allowed to decrypt.
 *
 * Pending reveals are not recipient-visible until the containing
 * message has been successfully appended to S2.
 */
export function getRecipientGrantCiphertext(encryptedValue: string | null): string | null {
	if (!encryptedValue || encryptedValue.startsWith(PENDING_REVEAL_PREFIX)) {
		return null;
	}

	return encryptedValue;
}
