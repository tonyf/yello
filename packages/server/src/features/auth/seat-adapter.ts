import type { DBAdapter } from "@better-auth/core/db/adapter";
import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { type DbTransaction, db } from "@server/db";
import * as schema from "@server/db/schema";
import { requireOrganizationSeat } from "@server/features/organization-seats";
import { z } from "zod";

/** Both add-member and accept-invitation create memberships through this adapter.
 * Admission and insertion share a transaction, including any team memberships
 * created by Better Auth before the organization member is inserted.
 */
export function seatAwareAdapter() {
	const config = { provider: "pg" as const, schema };
	const factory = drizzleAdapter(db, config);

	return ((options) => {
		function guard(adapter: DBAdapter, tx?: DbTransaction): DBAdapter {
			const guarded: DBAdapter = {
				...adapter,
				transaction: (callback) =>
					tx
						? callback(guarded)
						: db.transaction((transaction) =>
								callback(guard(drizzleAdapter(transaction, config)(options), transaction)),
							),
				create: async (params) => {
					if (params.model !== "member") return adapter.create(params);
					const organizationId = z.string().safeParse(params.data.organizationId).data;

					if (organizationId === undefined) throw new Error("Missing membership organization");

					if (!tx)
						return db.transaction((transaction) =>
							guard(drizzleAdapter(transaction, config)(options), transaction).create(params),
						);
					await requireOrganizationSeat(tx, organizationId, z.string().safeParse(params.data.role).data);

					return adapter.create(params);
				},
			};

			return guarded;
		}

		return guard(factory(options));
	}) satisfies ReturnType<typeof drizzleAdapter>;
}
