import { z } from "zod";

// Select only these account fields; never spread a session or database row into PostHog.
export const analyticsPerson = z.object({
	id: z.uuid(),
	email: z.string(),
	name: z.string(),
	username: z.string().nullable().optional(),
});

export type AnalyticsPerson = z.infer<typeof analyticsPerson>;

export function analyticsPersonProperties(person: AnalyticsPerson) {
	return {
		email: person.email,
		name: person.name,
		username: person.username ?? null,
		owner_user_id: person.id,
		actor_type: "human",
	};
}
