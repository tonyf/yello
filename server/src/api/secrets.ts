import "dotenv/config";

import { and, count, eq, inArray, isNull, or } from "drizzle-orm";
import { Hono } from "hono";
import { vValidator } from "@hono/valibot-validator";
import * as v from "valibot";
import { db } from "@/db";
import { member, secret } from "@/db/schema";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { requireAuth } from "@/lib/auth";
import { encrypt, decrypt } from "@/lib/crypto";
import {
	buildPaginatedResponse,
	combineConditions,
	paginateQuery,
	parsePaginationParams,
	searchCondition,
} from "@/lib/pagination";
import { validationHook } from "@/lib/validators";

const listSecretsQuery = v.object({
	search: v.optional(v.string()),
	scope: v.optional(v.picklist(["personal", "org"])),
});

const createSecretBody = v.object({
	name: v.pipe(
		v.string("Secret name is required"),
		v.trim(),
		v.nonEmpty("Secret name is required"),
	),
	value: v.pipe(
		v.string("Secret value is required"),
		v.nonEmpty("Secret value is required"),
	),
	description: v.optional(v.string()),
	scope: v.optional(v.picklist(["user", "org"])),
});

const updateSecretBody = v.object({
	name: v.optional(v.string()),
	value: v.optional(v.string()),
	description: v.optional(v.string()),
});

const resolveSecretsBody = v.object({
	ids: v.pipe(
		v.array(v.string()),
		v.nonEmpty("ids array is required"),
	),
	orgId: v.optional(v.string()),
});

const selectWithoutValue = {
	id: secret.id,
	name: secret.name,
	description: secret.description,
	userId: secret.userId,
	organizationId: secret.organizationId,
	createdAt: secret.createdAt,
	updatedAt: secret.updatedAt,
};

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get("/", vValidator("query", listSecretsQuery, validationHook), async (c) => {
		const user = c.get("user");
		const session = c.get("session");
		const orgId = session.activeOrganizationId;
		const { scope } = c.req.valid("query");

		const search = c.req.query("search");
		const pagination = parsePaginationParams(c);

		const scopeConditions = [];

		if (!scope || scope === "personal") {
			scopeConditions.push(and(eq(secret.userId, user.id), isNull(secret.organizationId)));
		}

		if (orgId && (!scope || scope === "org")) {
			const [membership] = await db
				.select()
				.from(member)
				.where(and(eq(member.organizationId, orgId), eq(member.userId, user.id)));

			if (membership) {
				scopeConditions.push(eq(secret.organizationId, orgId));
			}
		}

		if (scopeConditions.length === 0) {
			return c.json(buildPaginatedResponse([], 0, pagination));
		}

		const where = combineConditions(
			or(...scopeConditions),
			searchCondition(secret.name, search),
		);

		const [{ total }] = await db
			.select({ total: count() })
			.from(secret)
			.where(where);

		const secrets = await paginateQuery(
			db.select(selectWithoutValue).from(secret).where(where).$dynamic(),
			pagination,
		);

		return c.json(buildPaginatedResponse(secrets, total, pagination));
	})
	.post("/", vValidator("json", createSecretBody, validationHook), async (c) => {
		const user = c.get("user");
		const session = c.get("session");
		const body = c.req.valid("json");

		const targetOrgId = body.scope === "org" ? session.activeOrganizationId : null;

		if (body.scope === "org" && !targetOrgId) {
			return c.json({ error: "No active organization in session" }, 400);
		}

		if (targetOrgId) {
			const [membership] = await db
				.select()
				.from(member)
				.where(and(eq(member.organizationId, targetOrgId), eq(member.userId, user.id)));

			if (!membership) {
				return c.json({ error: "Not a member of this organization" }, 403);
			}
		}

		const id = crypto.randomUUID();
		const [created] = await db
			.insert(secret)
			.values({
				id,
				name: body.name,
				value: encrypt(body.value),
				description: body.description?.trim() || null,
				userId: user.id,
				organizationId: targetOrgId,
			})
			.returning(selectWithoutValue);

		return c.json(created, 201);
	})
	.delete("/:id", async (c) => {
		const user = c.get("user");
		const secretId = c.req.param("id");

		const [existing] = await db
			.select(selectWithoutValue)
			.from(secret)
			.where(eq(secret.id, secretId));

		if (!existing) {
			return c.json({ error: "Secret not found" }, 404);
		}

		if (!existing.organizationId) {
			if (existing.userId !== user.id) {
				return c.json({ error: "Forbidden" }, 403);
			}
		} else {
			const [membership] = await db
				.select()
				.from(member)
				.where(and(eq(member.organizationId, existing.organizationId), eq(member.userId, user.id)));

			if (!membership) {
				return c.json({ error: "Forbidden" }, 403);
			}
		}

		await db.delete(secret).where(eq(secret.id, secretId));
		return c.json({ success: true });
	})
	.put("/:id", vValidator("json", updateSecretBody, validationHook), async (c) => {
		const user = c.get("user");
		const secretId = c.req.param("id");
		const body = c.req.valid("json");

		const [existing] = await db
			.select(selectWithoutValue)
			.from(secret)
			.where(eq(secret.id, secretId));

		if (!existing) {
			return c.json({ error: "Secret not found" }, 404);
		}

		if (!existing.organizationId) {
			if (existing.userId !== user.id) {
				return c.json({ error: "Forbidden" }, 403);
			}
		} else {
			const [membership] = await db
				.select()
				.from(member)
				.where(and(eq(member.organizationId, existing.organizationId), eq(member.userId, user.id)));

			if (!membership) {
				return c.json({ error: "Forbidden" }, 403);
			}
		}

		const updates: Record<string, unknown> = {};
		if (body.name?.trim()) updates.name = body.name.trim();
		if (body.value?.trim()) updates.value = encrypt(body.value.trim());
		if (body.description !== undefined) updates.description = body.description?.trim() || null;

		if (Object.keys(updates).length === 0) {
			return c.json({ error: "No fields to update" }, 400);
		}

		const [updated] = await db
			.update(secret)
			.set(updates)
			.where(eq(secret.id, secretId))
			.returning(selectWithoutValue);

		return c.json(updated);
	})
	.post("/resolve", vValidator("json", resolveSecretsBody, validationHook), async (c) => {
		const user = c.get("user");
		const { ids, orgId } = c.req.valid("json");

		if (orgId) {
			const [membership] = await db
				.select()
				.from(member)
				.where(and(eq(member.organizationId, orgId), eq(member.userId, user.id)));

			if (!membership) {
				return c.json({ error: "Not a member of this organization" }, 403);
			}
		}

		const rows = await db
			.select({ id: secret.id, name: secret.name, value: secret.value, userId: secret.userId, organizationId: secret.organizationId })
			.from(secret)
			.where(inArray(secret.id, ids));

		const resolved: Record<string, string> = {};
		for (const row of rows) {
			const isOwner = row.userId === user.id && !row.organizationId;
			const isOrgSecret = row.organizationId && row.organizationId === orgId;
			if (!isOwner && !isOrgSecret) continue;

			resolved[row.name] = decrypt(row.value);
		}

		return c.json(resolved);
	});

export default app;
