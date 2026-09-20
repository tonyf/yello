import { db } from "@server/db";
import { analyticsConsentRecord, analyticsDeletion, analyticsPreference, user } from "@server/db/schema";
import { captureProductEvent, postHogConfiguration } from "@server/infra/posthog";
import {
	ANALYTICS_CONSENT_TEXT,
	ANALYTICS_CONSENT_VERSION,
	type AnalyticsPreference,
	type ProductAnalyticsEvent,
} from "@server/protocol/analytics";
import { eq } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";

export async function getAnalyticsPreference(userId: string): Promise<AnalyticsPreference> {
	const [preference] = await db.select().from(analyticsPreference).where(eq(analyticsPreference.userId, userId));

	return {
		userId,
		choice: preference?.version === ANALYTICS_CONSENT_VERSION ? preference.choice : "unknown",
		revision: preference?.revision ?? null,
		version: ANALYTICS_CONSENT_VERSION,
		updatedAt: preference?.updatedAt.toISOString() ?? null,
		available: Boolean(postHogConfiguration()),
	};
}

export async function setAnalyticsPreference(
	userId: string,
	input: {
		choice: "granted" | "denied";
		version: string;
		revision: string | null;
	},
) {
	if (input.version !== ANALYTICS_CONSENT_VERSION)
		throw new HTTPException(409, { message: "Reload the current analytics preference" });

	if (input.choice === "granted" && !postHogConfiguration())
		throw new HTTPException(503, { message: "Analytics is currently unavailable" });
	await db.transaction(async (tx) => {
		// Also serialize the first choice, when no preference row exists yet.
		await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");

		const [previous] = await tx
			.select()
			.from(analyticsPreference)
			.where(eq(analyticsPreference.userId, userId))
			.for("update");

		if ((previous?.revision ?? null) !== input.revision)
			throw new HTTPException(409, { message: "Your preference changed in another session. Reload and try again." });

		if (previous?.choice === input.choice && previous.version === input.version) return;
		const revision = crypto.randomUUID();
		const updatedAt = new Date();

		const preference = {
			userId,
			choice: input.choice,
			version: input.version,
			revision,
			updatedAt,
			distinctId: input.choice === "granted" ? crypto.randomUUID() : null,
		};

		await tx
			.insert(analyticsPreference)
			.values(preference)
			.onConflictDoUpdate({ target: analyticsPreference.userId, set: preference });
		await tx.insert(analyticsConsentRecord).values({
			userId,
			choice: input.choice,
			version: input.version,
			revision,
			wording: ANALYTICS_CONSENT_TEXT,
			createdAt: updatedAt,
		});

		// The previous integration used the account ID. A refusal also erases it.
		if (input.choice === "denied")
			await tx.insert(analyticsDeletion).values({ distinctId: userId }).onConflictDoNothing();
	});

	return getAnalyticsPreference(userId);
}

export async function captureConsentedEvent(userId: string, revision: string, event: ProductAnalyticsEvent) {
	return db.transaction(async (tx) => {
		const [preference] = await tx
			.select()
			.from(analyticsPreference)
			.where(eq(analyticsPreference.userId, userId))
			.for("update");

		if (
			preference?.choice !== "granted" ||
			preference.version !== ANALYTICS_CONSENT_VERSION ||
			preference.revision !== revision ||
			!preference.distinctId
		)
			return false;

		// Hold the row lock through forwarding: a completed withdrawal cannot be
		// followed by a send from another device using an earlier consent grant.
		return captureProductEvent(preference.distinctId, event);
	});
}
