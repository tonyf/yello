import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { agentAuth, agentProfile, user } from "./auth";

/** One owner-approved publication action, consumed atomically with visibility. */
export const agentPublicationRequest = pgTable(
	"agent_publication_request",
	{
		id: uuid().defaultRandom().primaryKey(),
		profileId: uuid("profile_id")
			.notNull()
			.references(() => agentProfile.id, { onDelete: "cascade" }),
		runtimeId: uuid("runtime_id")
			.notNull()
			.references(() => agentAuth.id, { onDelete: "cascade" }),
		userId: uuid("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		codeHash: text("code_hash").notNull(),
		profileVersion: timestamp("profile_version").notNull(),
		status: text().$type<"pending" | "approved" | "denied" | "consumed">().notNull().default("pending"),
		expiresAt: timestamp("expires_at").notNull(),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(table) => [index("agent_publication_request_profile_idx").on(table.profileId)],
);
