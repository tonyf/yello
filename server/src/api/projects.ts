import "dotenv/config";

import { and, count, eq } from "drizzle-orm";
import { Hono } from "hono";
import { vValidator } from "@hono/valibot-validator";
import * as v from "valibot";
import { db } from "@/db";
import { member, project } from "@/db/schema";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { requireAuth } from "@/lib/auth";
import {
	buildPaginatedResponse,
	combineConditions,
	paginateQuery,
	parsePaginationParams,
	searchCondition,
} from "@/lib/pagination";
import { validationHook } from "@/lib/validators";

const listProjectsQuery = v.object({
	orgId: v.pipe(
		v.string("orgId query parameter is required"),
		v.nonEmpty("orgId query parameter is required"),
	),
	search: v.optional(v.string()),
});

const createProjectBody = v.object({
	name: v.pipe(
		v.string("Project name is required"),
		v.trim(),
		v.nonEmpty("Project name is required"),
	),
	orgId: v.pipe(
		v.string("Organization ID is required"),
		v.nonEmpty("Organization ID is required"),
	),
	description: v.optional(v.string()),
	tags: v.optional(v.array(v.string())),
});

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get("/", vValidator("query", listProjectsQuery, validationHook), async (c) => {
		const user = c.get("user");
		const { orgId } = c.req.valid("query");

		const [membership] = await db
			.select()
			.from(member)
			.where(and(eq(member.organizationId, orgId), eq(member.userId, user.id)));

		if (!membership) {
			return c.json({ error: "Not a member of this organization" }, 403);
		}

		const search = c.req.query("search");
		const pagination = parsePaginationParams(c);

		const where = combineConditions(
			eq(project.organizationId, orgId),
			searchCondition(project.name, search),
		);

		const [{ total }] = await db
			.select({ total: count() })
			.from(project)
			.where(where);

		const projects = await paginateQuery(
			db.select().from(project).where(where).$dynamic(),
			pagination,
		);

		return c.json(buildPaginatedResponse(projects, total, pagination));
	})
	.post("/", vValidator("json", createProjectBody, validationHook), async (c) => {
		const user = c.get("user");
		const body = c.req.valid("json");

		const [membership] = await db
			.select()
			.from(member)
			.where(and(eq(member.organizationId, body.orgId), eq(member.userId, user.id)));

		if (!membership) {
			return c.json({ error: "Not a member of this organization" }, 403);
		}

		const id = crypto.randomUUID();
		const [created] = await db
			.insert(project)
			.values({
				id,
				name: body.name,
				description: body.description?.trim() || null,
				organizationId: body.orgId,
				tags: body.tags?.length ? body.tags : null,
			})
			.returning();

		return c.json(created, 201);
	});

export default app;
