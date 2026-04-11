import { relations } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { account, invitation, member, organization, session, user } from "./auth-schema";

export {
	account,
	apikey,
	invitation,
	member,
	organization,
	session,
	user,
	verification,
} from "./auth-schema";

// ---------------------------------------------------------------------------
// App tables — safe from better-auth regeneration
// ---------------------------------------------------------------------------
