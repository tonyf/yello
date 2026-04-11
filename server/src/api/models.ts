import "dotenv/config";

import { and, count, eq, or } from "drizzle-orm";
import { Hono } from "hono";
import { vValidator } from "@hono/valibot-validator";
import * as v from "valibot";
import { db } from "@/db";
import { member, model, project } from "@/db/schema";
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

const listModelsQuery = v.object({
	orgId: v.pipe(
		v.string("orgId query parameter is required"),
		v.nonEmpty("orgId query parameter is required"),
	),
	search: v.optional(v.string()),
	architecture: v.optional(v.string()),
	stage: v.optional(v.string()),
	projectId: v.optional(v.string()),
});

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get("/", vValidator("query", listModelsQuery, validationHook), async (c) => {
		const user = c.get("user");
		const { orgId, search, architecture, stage, projectId } = c.req.valid("query");

		const [membership] = await db
			.select()
			.from(member)
			.where(and(eq(member.organizationId, orgId), eq(member.userId, user.id)));

		if (!membership) {
			return c.json({ error: "Not a member of this organization" }, 403);
		}

		const pagination = parsePaginationParams(c);

		const searchWhere = search?.trim()
			? or(
					searchCondition(model.name, search),
					searchCondition(model.slug, search),
				)
			: undefined;

		const where = combineConditions(
			eq(model.organizationId, orgId),
			searchWhere,
			architecture ? eq(model.architecture, architecture) : undefined,
			stage ? eq(model.stage, stage) : undefined,
			projectId ? eq(model.projectId, projectId) : undefined,
		);

		const [{ total }] = await db
			.select({ total: count() })
			.from(model)
			.leftJoin(project, eq(model.projectId, project.id))
			.where(where);

		const models = await paginateQuery(
			db
				.select({
					id: model.id,
					name: model.name,
					slug: model.slug,
					description: model.description,
					version: model.version,
					architecture: model.architecture,
					stage: model.stage,
					projectId: model.projectId,
					projectName: project.name,
					organizationId: model.organizationId,
					createdById: model.createdById,
					parameters: model.parameters,
					metrics: model.metrics,
					tags: model.tags,
					createdAt: model.createdAt,
					updatedAt: model.updatedAt,
				})
				.from(model)
				.leftJoin(project, eq(model.projectId, project.id))
				.where(where)
				.$dynamic(),
			pagination,
		);

		return c.json(buildPaginatedResponse(models, total, pagination));
	});

export default app;
