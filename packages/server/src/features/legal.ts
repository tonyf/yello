import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { db } from "@server/db";
import { legalAcceptance } from "@server/db/schema";
import { and, eq } from "drizzle-orm";

export const LEGAL_VERSION = "2026-09-21.1";

export const LEGAL_DOCUMENT_NAMES = ["terms", "privacy"] as const;

export type LegalDocumentName = (typeof LEGAL_DOCUMENT_NAMES)[number];

// SAFETY: The tuple supplies every LegalDocumentName exactly once, and readFileSync returns a string for each.
export const legalDocuments = Object.fromEntries(
	LEGAL_DOCUMENT_NAMES.map((name) => [
		name,
		readFileSync(new URL(`../../legal/${LEGAL_VERSION}/${name}.md`, import.meta.url), "utf8"),
	]),
) as Record<LegalDocumentName, string>;

// Hash the actual immutable text served to readers, including document names.
export const legalDocumentDigest = createHash("sha256")
	.update(JSON.stringify(LEGAL_DOCUMENT_NAMES.map((name) => [name, legalDocuments[name]])))
	.digest("hex");

/** Publish only after the operational commitments have been verified. The same
 * server flag controls public draft labels, enrollment, and API enforcement.
 */
export function legalPublished() {
	const configured = process.env.YELLO_LEGAL_VERSION;

	if (configured && configured !== LEGAL_VERSION) throw new Error("Unknown YELLO_LEGAL_VERSION");

	return configured === LEGAL_VERSION;
}

export type LegalScope = { scopeId: string; scopeType: "user" | "organization" };

export function legalScope(userId: string, organizationId?: string | null): LegalScope {
	return organizationId
		? { scopeId: organizationId, scopeType: "organization" }
		: { scopeId: userId, scopeType: "user" };
}

export async function hasAcceptedTerms(
	scope: LegalScope,
	options: { database?: Pick<typeof db, "select">; lock?: boolean } = {},
) {
	if (!legalPublished()) return true;

	const query = (options.database ?? db)
		.select({ digest: legalAcceptance.documentDigest })
		.from(legalAcceptance)
		.where(
			and(
				eq(legalAcceptance.scopeId, scope.scopeId),
				eq(legalAcceptance.scopeType, scope.scopeType),
				eq(legalAcceptance.version, LEGAL_VERSION),
			),
		)
		.limit(1);

	const [record] = await (options.lock ? query.for("share") : query);

	return record?.digest === legalDocumentDigest;
}

export async function recordTermsAcceptance(
	scope: LegalScope,
	userId: string,
	action = "accept_terms_and_acknowledge_privacy",
) {
	await db
		.insert(legalAcceptance)
		.values({ ...scope, userId, version: LEGAL_VERSION, documentDigest: legalDocumentDigest, action })
		.onConflictDoNothing();

	// A changed document may never silently replace the evidence of an old act.
	if (!(await hasAcceptedTerms(scope))) throw new Error("Legal document version was changed after acceptance");
}
