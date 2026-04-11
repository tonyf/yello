import "dotenv/config";

import { and, count, eq } from "drizzle-orm";
import { Hono } from "hono";
import { S3Client, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { vValidator } from "@hono/valibot-validator";
import * as v from "valibot";
import { db } from "@/db";
import { dataset, member, secret } from "@/db/schema";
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

const listDatasetsQuery = v.object({
	orgId: v.pipe(
		v.string("orgId query parameter is required"),
		v.nonEmpty("orgId query parameter is required"),
	),
	search: v.optional(v.string()),
	type: v.optional(v.string()),
	storageBackend: v.optional(v.string()),
});

const createDatasetBody = v.pipe(
	v.object({
		name: v.pipe(
			v.string("Dataset name is required"),
			v.trim(),
			v.nonEmpty("Dataset name is required"),
		),
		orgId: v.pipe(
			v.string("Organization ID is required"),
			v.nonEmpty("Organization ID is required"),
		),
		description: v.optional(v.string()),
		tags: v.optional(v.array(v.string())),
		type: v.picklist(["lance", "lerobot"], "Dataset type must be 'lance' or 'lerobot'"),
		storageBackend: v.picklist(
			["s3", "huggingface"],
			"Storage backend must be 's3' or 'huggingface'",
		),
		uri: v.optional(v.pipe(v.string(), v.trim())),
		endpointUrl: v.optional(v.pipe(v.string(), v.trim())),
		region: v.optional(v.pipe(v.string(), v.trim())),
		accessKeySecretId: v.optional(v.string()),
		secretAccessKeySecretId: v.optional(v.string()),
		hfDatasetId: v.optional(v.pipe(v.string(), v.trim())),
		hfTokenSecretId: v.optional(v.string()),
	}),
	v.forward(
		v.check(
			(input) => input.storageBackend !== "s3" || !!input.uri,
			"Bucket URI is required for S3",
		),
		["uri"],
	),
	v.forward(
		v.check(
			(input) => input.storageBackend !== "s3" || !!input.endpointUrl,
			"Endpoint URL is required for S3",
		),
		["endpointUrl"],
	),
	v.forward(
		v.check(
			(input) => input.storageBackend !== "s3" || !!input.region,
			"Region is required for S3",
		),
		["region"],
	),
	v.forward(
		v.check(
			(input) => input.storageBackend !== "huggingface" || !!input.hfDatasetId,
			"HuggingFace dataset ID is required",
		),
		["hfDatasetId"],
	),
);

const validateDatasetBody = v.pipe(
	v.object({
		storageBackend: v.picklist(
			["s3", "huggingface"],
			"Invalid storage backend",
		),
		uri: v.optional(v.string()),
		endpointUrl: v.optional(v.string()),
		region: v.optional(v.string()),
		accessKeySecretId: v.optional(v.string()),
		secretAccessKeySecretId: v.optional(v.string()),
		hfDatasetId: v.optional(v.string()),
		hfTokenSecretId: v.optional(v.string()),
	}),
	v.forward(
		v.check(
			(input) => input.storageBackend !== "s3" || !!input.uri,
			"URI is required for S3",
		),
		["uri"],
	),
	v.forward(
		v.check(
			(input) => input.storageBackend !== "s3" || !!input.endpointUrl,
			"Endpoint URL is required for S3",
		),
		["endpointUrl"],
	),
	v.forward(
		v.check(
			(input) => input.storageBackend !== "s3" || !!input.region,
			"Region is required for S3",
		),
		["region"],
	),
	v.forward(
		v.check(
			(input) => input.storageBackend !== "huggingface" || !!input.hfDatasetId,
			"HuggingFace dataset ID is required",
		),
		["hfDatasetId"],
	),
);

async function resolveSecretValue(secretId: string): Promise<string | null> {
	const [row] = await db
		.select({ value: secret.value })
		.from(secret)
		.where(eq(secret.id, secretId));
	return row?.value ?? null;
}

function parseS3Uri(uri: string): { bucket: string; prefix: string } | null {
	const match = uri.match(/^s3:\/\/([^/]+)\/?(.*)$/);
	if (!match) return null;
	return { bucket: match[1], prefix: match[2] || "" };
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.get("/", vValidator("query", listDatasetsQuery, validationHook), async (c) => {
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
		const type = c.req.query("type");
		const storageBackend = c.req.query("storageBackend");
		const pagination = parsePaginationParams(c);

		const where = combineConditions(
			eq(dataset.organizationId, orgId),
			searchCondition(dataset.name, search),
			type ? eq(dataset.type, type) : undefined,
			storageBackend ? eq(dataset.storageBackend, storageBackend) : undefined,
		);

		const [{ total }] = await db
			.select({ total: count() })
			.from(dataset)
			.where(where);

		const datasets = await paginateQuery(
			db.select().from(dataset).where(where).$dynamic(),
			pagination,
		);

		return c.json(buildPaginatedResponse(datasets, total, pagination));
	})
	.post("/", vValidator("json", createDatasetBody, validationHook), async (c) => {
		const user = c.get("user");
		const body = c.req.valid("json");

		const [membership] = await db
			.select()
			.from(member)
			.where(and(eq(member.organizationId, body.orgId), eq(member.userId, user.id)));

		if (!membership) {
			return c.json({ error: "Not a member of this organization" }, 403);
		}

		const isS3 = body.storageBackend === "s3";
		const isHf = body.storageBackend === "huggingface";

		const id = crypto.randomUUID();
		const [created] = await db
			.insert(dataset)
			.values({
				id,
				name: body.name,
				description: body.description?.trim() || null,
				type: body.type,
				storageBackend: body.storageBackend,
				organizationId: body.orgId,
				createdById: user.id,
				tags: body.tags?.length ? body.tags : null,
				uri: isS3 ? body.uri ?? null : null,
				endpointUrl: isS3 ? body.endpointUrl ?? null : null,
				region: isS3 ? body.region ?? null : null,
				accessKeySecretId: isS3 ? body.accessKeySecretId || null : null,
				secretAccessKeySecretId: isS3 ? body.secretAccessKeySecretId || null : null,
				hfDatasetId: isHf ? body.hfDatasetId ?? null : null,
				hfTokenSecretId: isHf ? body.hfTokenSecretId || null : null,
			})
			.returning();

		return c.json(created, 201);
	})
	.post("/validate", vValidator("json", validateDatasetBody, validationHook), async (c) => {
		const body = c.req.valid("json");

		if (body.storageBackend === "s3") {
			const parsed = parseS3Uri(body.uri ?? "");
			if (!parsed) {
				return c.json({ valid: false, error: "Invalid S3 URI format. Expected s3://bucket/prefix" }, 400);
			}

			let accessKeyId: string | undefined;
			let secretAccessKey: string | undefined;

			if (body.accessKeySecretId) {
				const val = await resolveSecretValue(body.accessKeySecretId);
				if (!val) return c.json({ valid: false, error: "Access key secret not found" }, 400);
				accessKeyId = val;
			}
			if (body.secretAccessKeySecretId) {
				const val = await resolveSecretValue(body.secretAccessKeySecretId);
				if (!val) return c.json({ valid: false, error: "Secret access key secret not found" }, 400);
				secretAccessKey = val;
			}

			try {
				const client = new S3Client({
					endpoint: body.endpointUrl,
					region: body.region,
					forcePathStyle: true,
					...(accessKeyId && secretAccessKey
						? { credentials: { accessKeyId, secretAccessKey } }
						: {}),
				});

				const result = await client.send(
					new ListObjectsV2Command({
						Bucket: parsed.bucket,
						Prefix: parsed.prefix,
						MaxKeys: 1,
					}),
				);

				const objectCount = result.KeyCount ?? 0;
				return c.json({
					valid: true,
					message: objectCount > 0
						? `Connection successful. Found objects in ${parsed.bucket}.`
						: `Connection successful. Bucket ${parsed.bucket} is accessible but no objects found at the given prefix.`,
				});
			} catch (err) {
				const message = err instanceof Error ? err.message : "Unknown S3 error";
				return c.json({ valid: false, error: `S3 connection failed: ${message}` });
			}
		}

		if (body.storageBackend === "huggingface") {
			const headers: Record<string, string> = {};
			if (body.hfTokenSecretId) {
				const token = await resolveSecretValue(body.hfTokenSecretId);
				if (!token) return c.json({ valid: false, error: "HF token secret not found" }, 400);
				headers.Authorization = `Bearer ${token}`;
			}

			try {
				const res = await fetch(
					`https://huggingface.co/api/datasets/${body.hfDatasetId}`,
					{ headers },
				);

				if (res.ok) {
					const data = await res.json() as { id?: string };
					return c.json({
						valid: true,
						message: `Connection successful. Dataset "${data.id ?? body.hfDatasetId}" is accessible.`,
					});
				}

				if (res.status === 401 || res.status === 403) {
					return c.json({ valid: false, error: "Authentication failed. Check your HF token." });
				}
				if (res.status === 404) {
					return c.json({ valid: false, error: `Dataset "${body.hfDatasetId}" not found on HuggingFace.` });
				}

				return c.json({ valid: false, error: `HuggingFace API returned status ${res.status}` });
			} catch (err) {
				const message = err instanceof Error ? err.message : "Unknown error";
				return c.json({ valid: false, error: `HuggingFace connection failed: ${message}` });
			}
		}

		return c.json({ valid: false, error: "Unexpected backend" }, 400);
	})
	.delete("/:id", async (c) => {
		const user = c.get("user");
		const datasetId = c.req.param("id");

		const [existing] = await db
			.select()
			.from(dataset)
			.where(eq(dataset.id, datasetId));

		if (!existing || !existing.organizationId) {
			return c.json({ error: "Dataset not found" }, 404);
		}

		const [membership] = await db
			.select()
			.from(member)
			.where(
				and(
					eq(member.organizationId, existing.organizationId),
					eq(member.userId, user.id),
				),
			);

		if (!membership) {
			return c.json({ error: "Not a member of this organization" }, 403);
		}

		await db.delete(dataset).where(eq(dataset.id, datasetId));

		return c.json({ success: true });
	});

export default app;
