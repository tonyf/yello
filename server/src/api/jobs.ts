import "dotenv/config";

import { and, count, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { vValidator } from "@hono/valibot-validator";
import * as v from "valibot";
import { db } from "@/db";
import { job, member, model, project } from "@/db/schema";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { requireAuth } from "@/lib/auth";
import { debitOrg, getBalance, maybeAutoRecharge } from "@/lib/credits";
import {
	buildPaginatedResponse,
	combineConditions,
	paginateQuery,
	parsePaginationParams,
	searchCondition,
} from "@/lib/pagination";
import { validationHook } from "@/lib/validators";

const listJobsQuery = v.object({
	orgId: v.pipe(
		v.string("orgId query parameter is required"),
		v.nonEmpty("orgId query parameter is required"),
	),
	projectId: v.optional(v.string()),
	status: v.optional(v.string()),
	search: v.optional(v.string()),
});

const createJobBody = v.object({
	name: v.pipe(
		v.string("Job name is required"),
		v.trim(),
		v.nonEmpty("Job name is required"),
	),
	projectId: v.pipe(
		v.string("Project ID is required"),
		v.nonEmpty("Project ID is required"),
	),
	description: v.optional(v.string()),
	config: v.optional(v.record(v.string(), v.unknown())),
	estimatedCostCents: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
});

async function verifyOrgMembership(userId: string, orgId: string) {
	const [membership] = await db
		.select()
		.from(member)
		.where(and(eq(member.organizationId, orgId), eq(member.userId, userId)));

	return !!membership;
}

async function verifyProjectMembership(userId: string, projectId: string) {
	const [proj] = await db
		.select()
		.from(project)
		.where(eq(project.id, projectId));

	if (!proj || !proj.organizationId) {
		return { ok: false as const, error: "Project not found", status: 404 as const };
	}

	const [membership] = await db
		.select()
		.from(member)
		.where(
			and(
				eq(member.organizationId, proj.organizationId),
				eq(member.userId, userId),
			),
		);

	if (!membership) {
		return { ok: false as const, error: "Not a member of this organization", status: 403 as const };
	}

	return { ok: true as const, project: proj };
}

async function verifyJobAccess(userId: string, jobId: string) {
	const [found] = await db
		.select()
		.from(job)
		.where(eq(job.id, jobId));

	if (!found || !found.projectId) {
		return { ok: false as const, error: "Job not found", status: 404 as const };
	}

	const check = await verifyProjectMembership(userId, found.projectId);
	if (!check.ok) {
		return check;
	}

	return { ok: true as const, job: found, project: check.project };
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get("/:id", async (c) => {
		const user = c.get("user");
		const jobId = c.req.param("id");

		const check = await verifyJobAccess(user.id, jobId);
		if (!check.ok) {
			return c.json({ error: check.error }, check.status);
		}

		const models = check.job.projectId
			? await db
					.select()
					.from(model)
					.where(eq(model.projectId, check.job.projectId))
			: [];

		return c.json({
			...check.job,
			projectName: check.project.name,
			models,
		});
	})
	.get("/", vValidator("query", listJobsQuery, validationHook), async (c) => {
		const user = c.get("user");
		const { orgId, projectId, status, search } = c.req.valid("query");

		const isMember = await verifyOrgMembership(user.id, orgId);
		if (!isMember) {
			return c.json({ error: "Not a member of this organization" }, 403);
		}

		const orgProjects = await db
			.select({ id: project.id, name: project.name })
			.from(project)
			.where(eq(project.organizationId, orgId));

		if (orgProjects.length === 0) {
			const pagination = parsePaginationParams(c);
			return c.json(buildPaginatedResponse([], 0, pagination));
		}

		const projectMap = new Map(orgProjects.map((p) => [p.id, p.name]));
		let projectIds = orgProjects.map((p) => p.id);

		if (projectId) {
			if (!projectMap.has(projectId)) {
				const pagination = parsePaginationParams(c);
				return c.json(buildPaginatedResponse([], 0, pagination));
			}
			projectIds = [projectId];
		}

		const pagination = parsePaginationParams(c);

		const where = combineConditions(
			inArray(job.projectId, projectIds),
			status ? eq(job.status, status) : undefined,
			searchCondition(job.name, search),
		);

		const [{ total }] = await db
			.select({ total: count() })
			.from(job)
			.where(where);

		const jobs = await paginateQuery(
			db.select().from(job).where(where).$dynamic(),
			pagination,
		);

		const result = jobs.map((j) => ({
			...j,
			projectName: j.projectId ? projectMap.get(j.projectId) ?? null : null,
		}));

		return c.json(buildPaginatedResponse(result, total, pagination));
	})
	.post("/", vValidator("json", createJobBody, validationHook), async (c) => {
		const user = c.get("user");
		const body = c.req.valid("json");

		const check = await verifyProjectMembership(user.id, body.projectId);
		if (!check.ok) {
			return c.json({ error: check.error }, check.status);
		}

		const orgId = check.project.organizationId;
		const costCents = body.estimatedCostCents ?? 0;

		if (costCents > 0 && orgId) {
			const balance = await getBalance(orgId);
			if (balance.balanceCents < costCents) {
				return c.json(
					{
						error: "Insufficient credits",
						required: costCents,
						available: balance.balanceCents,
					},
					402,
				);
			}
		}

		const id = crypto.randomUUID();
		const [created] = await db
			.insert(job)
			.values({
				id,
				name: body.name,
				description: body.description?.trim() || null,
				status: "queued",
				config: body.config ?? null,
				projectId: body.projectId,
			})
			.returning();

		if (costCents > 0 && orgId) {
			try {
				await debitOrg(orgId, costCents, {
					type: "deduction",
					description: `Job "${body.name}" — estimated cost`,
					jobId: id,
				});
				maybeAutoRecharge(orgId).catch(() => {});
			} catch {
				await db.delete(job).where(eq(job.id, id));
				return c.json({ error: "Failed to deduct credits" }, 402);
			}
		}

		return c.json(created, 201);
	})
	.post("/:id/pause", async (c) => {
		const user = c.get("user");
		const jobId = c.req.param("id");

		const check = await verifyJobAccess(user.id, jobId);
		if (!check.ok) {
			return c.json({ error: check.error }, check.status);
		}

		const pausable = ["queued", "starting", "running"];
		if (!pausable.includes(check.job.status)) {
			return c.json(
				{ error: `Cannot pause a job with status "${check.job.status}"` },
				409,
			);
		}

		const [updated] = await db
			.update(job)
			.set({ status: "stopped", updatedAt: sql`now()` })
			.where(eq(job.id, jobId))
			.returning();

		return c.json(updated);
	})
	.post("/:id/resume", async (c) => {
		const user = c.get("user");
		const jobId = c.req.param("id");

		const check = await verifyJobAccess(user.id, jobId);
		if (!check.ok) {
			return c.json({ error: check.error }, check.status);
		}

		const resumable = ["stopped", "failed"];
		if (!resumable.includes(check.job.status)) {
			return c.json(
				{ error: `Cannot resume a job with status "${check.job.status}"` },
				409,
			);
		}

		const [updated] = await db
			.update(job)
			.set({ status: "queued", updatedAt: sql`now()` })
			.where(eq(job.id, jobId))
			.returning();

		return c.json(updated);
	})
	.delete("/:id", async (c) => {
		const user = c.get("user");
		const jobId = c.req.param("id");

		const check = await verifyJobAccess(user.id, jobId);
		if (!check.ok) {
			return c.json({ error: check.error }, check.status);
		}

		await db.delete(job).where(eq(job.id, jobId));

		return c.json({ success: true });
	});

export default app;
