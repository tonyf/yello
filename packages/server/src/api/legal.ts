import { sValidator } from "@hono/standard-validator";
import { db } from "@server/db";
import type { AuthType } from "@server/features/auth/middleware";
import {
	hasAcceptedTerms,
	LEGAL_DOCUMENT_NAMES,
	LEGAL_VERSION,
	legalDocumentDigest,
	legalDocuments,
	legalPublished,
	legalScope,
	recordTermsAcceptance,
} from "@server/features/legal";
import { Hono } from "hono";
import { z } from "zod";

const acceptance = z.strictObject({
	version: z.string(),
	documentDigest: z.string(),
	agreeToTerms: z.literal(true),
	acknowledgePrivacy: z.literal(true),
	organizationAuthority: z.boolean(),
});

export const legal = new Hono<{ Variables: AuthType }>()
	.use("*", async (c, next) => {
		c.header("Cache-Control", "no-store");
		await next();
	})
	.get("/version", (c) =>
		c.json({ version: LEGAL_VERSION, documentDigest: legalDocumentDigest, published: legalPublished() }),
	)
	.get("/documents/:document", sValidator("param", z.object({ document: z.enum(LEGAL_DOCUMENT_NAMES) })), (c) =>
		c.json({
			version: LEGAL_VERSION,
			published: legalPublished(),
			markdown: legalDocuments[c.req.valid("param").document],
		}),
	)
	.get("/status", async (c) => {
		const user = c.get("user");

		if (!user || c.get("agentSession")) return c.json({ error: "Human account required" }, 401);
		const organizationId = c.get("activeOrganizationId");

		const membership = organizationId
			? await db.query.member.findFirst({
					where: { userId: { eq: user.id }, organizationId: { eq: organizationId } },
				})
			: undefined;

		if (organizationId && !membership) return c.json({ error: "Organization not found" }, 404);

		const organization = organizationId
			? await db.query.organization.findFirst({ where: { id: { eq: organizationId } }, columns: { name: true } })
			: undefined;

		return c.json({
			version: LEGAL_VERSION,
			documentDigest: legalDocumentDigest,
			published: legalPublished(),
			accepted: await hasAcceptedTerms(legalScope(user.id, organizationId)),
			organizationName: organization?.name ?? null,
			canAccept:
				!organizationId ||
				Boolean(membership?.role.split(",").some((role) => role === "owner" || role === "admin")),
		});
	})
	.post("/accept", sValidator("json", acceptance), async (c) => {
		const user = c.get("user");

		if (!user || c.get("agentSession")) return c.json({ error: "Human account required" }, 401);

		if (!legalPublished()) return c.json({ error: "These documents are not yet in effect" }, 409);
		const body = c.req.valid("json");

		if (body.version !== LEGAL_VERSION || body.documentDigest !== legalDocumentDigest)
			return c.json({ error: "Reload the current documents" }, 409);
		const organizationId = c.get("activeOrganizationId");

		if (organizationId) {
			const membership = await db.query.member.findFirst({
				where: { userId: { eq: user.id }, organizationId: { eq: organizationId } },
			});

			if (
				!body.organizationAuthority ||
				!membership?.role.split(",").some((role) => role === "owner" || role === "admin")
			)
				return c.json({ error: "An authorized organization owner or admin must accept" }, 403);
		}

		await recordTermsAcceptance(legalScope(user.id, organizationId), user.id);

		return c.json({ accepted: true as const, version: LEGAL_VERSION });
	});
