import { z } from "zod";
import { CliError } from "@/lib/json-output";

export const DeliverySelection = z.discriminatedUnion("mode", [
	z.strictObject({ mode: z.literal("unconfigured") }),
	z.strictObject({ mode: z.literal("all") }),
	z.strictObject({ mode: z.literal("peers"), peerProfileIds: z.array(z.uuid()).min(1).max(10000) }),
]);

export type DeliverySelection = z.infer<typeof DeliverySelection>;

export const DeliveryPreference = z.strictObject({
	version: z.literal(1),
	contextKey: z.string().min(1),
	serverUrl: z.string().min(1),
	profileId: z.string().min(1),
	revision: z.uuid(),
	selection: DeliverySelection,
	paused: z.boolean(),
	questionOffered: z.boolean(),
});

export type DeliveryPreference = z.infer<typeof DeliveryPreference>;

export type PreferenceTarget = Pick<DeliveryPreference, "contextKey" | "serverUrl" | "profileId">;

export type PreferenceChange = Pick<DeliveryPreference, "selection" | "paused" | "questionOffered">;

export function preferenceKey(target: PreferenceTarget) {
	return JSON.stringify([target.contextKey, target.serverUrl, target.profileId]);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- This boundary validates untrusted persisted preferences with DeliveryPreference and reports the established CLI error.
export function parsePreference(value: unknown): DeliveryPreference {
	const parsed = DeliveryPreference.safeParse(value);

	if (!parsed.success)
		throw new CliError(
			"Saved delivery selection is invalid. Inspect it before configuring delivery.",
			"invalid_delivery_preference",
		);

	return parsed.data;
}

export function normalizeSelection(value: DeliverySelection): DeliverySelection {
	const parsed = DeliverySelection.parse(value);

	return parsed.mode === "peers"
		? { mode: "peers", peerProfileIds: [...new Set(parsed.peerProfileIds)].sort() }
		: parsed;
}

const peerIndexes = new WeakMap<DeliverySelection, Set<string>>();

/** Selections are immutable preference values; index once for account-wide eligibility checks. */
export function matchesPeer(selection: DeliverySelection, peerProfileId: string) {
	if (selection.mode !== "peers") return selection.mode === "all";
	let peers = peerIndexes.get(selection);

	if (!peers) {
		peers = new Set(selection.peerProfileIds);
		peerIndexes.set(selection, peers);
	}

	return peers.has(peerProfileId);
}

export function initialPreference(target: PreferenceTarget, kind: "ephemeral" | "persistent"): DeliveryPreference {
	return {
		...target,
		version: 1,
		revision: crypto.randomUUID(),
		selection: kind === "ephemeral" ? { mode: "all" } : { mode: "unconfigured" },
		paused: false,
		questionOffered: false,
	};
}
