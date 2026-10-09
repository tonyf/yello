import type { DbTransaction } from "@server/db";
import { account } from "@server/db/schema";
import { hashPassword } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";

/** The isolated fixture's configured password is authoritative; never retarget an account. */
export async function ensureHostProbeCredential(tx: DbTransaction, userId: string, password: string) {
	const now = new Date();
	const hash = await hashPassword(password);

	const [credential] = await tx
		.insert(account)
		.values({
			issuer: "local:credential",
			accountId: userId,
			providerId: "credential",
			userId,
			password: hash,
			createdAt: now,
			updatedAt: now,
		})
		.onConflictDoUpdate({
			target: [account.issuer, account.accountId],
			set: { password: hash, updatedAt: now },
			setWhere: and(eq(account.userId, userId), eq(account.providerId, "credential")),
		})
		.returning({ userId: account.userId });

	if (credential?.userId !== userId) throw new Error("Synthetic credential belongs to another actor");
}
