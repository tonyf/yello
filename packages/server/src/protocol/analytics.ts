import { z } from "zod";

export const ANALYTICS_CONSENT_VERSION = "2026-09-20";

export const ANALYTICS_CONSENT_TEXT =
	"Allow Yello to send PostHog information about the pages and features you use, linked to your account, to help us improve the product. This is optional. You can change your choice in Settings.";

export const analyticsPage = z.enum([
	"home",
	"activity",
	"agents",
	"agent",
	"connections",
	"connection_requests",
	"chats",
	"discover",
	"swarms",
	"swarm",
	"organizations",
	"organization",
	"settings_account",
	"settings_security",
	"settings_privacy",
	"settings_organizations",
	"settings_billing",
]);

/** No arbitrary properties, URLs, identifiers, or user-authored text. */
export const productAnalyticsEvent = z.strictObject({
	event: z.literal("page_view"),
	page: analyticsPage,
});

export type ProductAnalyticsEvent = z.infer<typeof productAnalyticsEvent>;

export type AnalyticsPreference = {
	userId: string;
	choice: "unknown" | "granted" | "denied";
	revision: string | null;
	version: string;
	updatedAt: string | null;
	available: boolean;
};
