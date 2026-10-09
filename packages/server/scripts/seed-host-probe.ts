import { S2, S2Error } from "@s2-dev/streamstore";
import { db, dbPool } from "@server/db";
import { account, user } from "@server/db/schema";
import { hashPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { ensureHostProbeActor } from "./host-probe-actor";

// This fixture must never run against the production environment or public resource.
if (process.env.RAILWAY_ENVIRONMENT_NAME !== "mcp-host-probe")
	throw new Error("Synthetic owner seeding is restricted to mcp-host-probe");

const resource = new URL(z.url().parse(process.env.YELLO_MCP_RESOURCE_URL));

if (!resource.hostname.endsWith(".up.railway.app") || resource.protocol !== "https:" || resource.pathname !== "/mcp")
	throw new Error("Synthetic owner seeding requires the isolated Railway HTTPS resource");

const database = new URL(z.url().parse(process.env.DATABASE_URL));

const expectedHost = z.string().endsWith(".railway.internal").parse(process.env.YELLO_MCP_HOST_PROBE_DATABASE_HOST);

if (database.hostname !== expectedHost || expectedHost === "postgres.railway.internal")
	throw new Error("Synthetic owner seeding requires the dedicated probe database");

const id = z.uuid().parse(process.env.YELLO_MCP_HOST_PROBE_OWNER_ID);

const email = z.email().parse(process.env.YELLO_MCP_HOST_PROBE_EMAIL);

if (!email.endsWith("@yello-probe.invalid"))
	throw new Error("Synthetic owner must use the dedicated invalid email domain");

const password = z.string().min(16).parse(process.env.YELLO_MCP_HOST_PROBE_PASSWORD);

const streamOrigin = "http://probe-streams.railway.internal:8080";

if (process.env.S2_BASIN_ENDPOINT !== streamOrigin || process.env.S2_BASIN !== "yello-host-probe")
	throw new Error("Synthetic probe requires its private S2 Lite service and basin");

try {
	if (process.argv.includes("--migrate")) {
		const migration = Bun.spawn(["bun", "run", "db:migrate"], {
			cwd: `${import.meta.dir}/..`,
			stdout: "inherit",
			stderr: "inherit",
		});

		if ((await migration.exited) !== 0) throw new Error("Isolated host-probe migration failed");
	}

	const storage = new S2({ accessToken: "ignored", endpoints: { account: streamOrigin, basin: streamOrigin } });

	try {
		await storage.basins.getConfig({ basin: "yello-host-probe" });
	} catch (error) {
		if (!(error instanceof S2Error && error.status === 404)) throw error;
		await storage.basins.create({ basin: "yello-host-probe", config: { createStreamOnAppend: true } });
	}

	await db.transaction(async (tx) => {
		const now = new Date();
		await tx
			.insert(user)
			.values({
				id,
				email,
				emailVerified: true,
				name: "Yello host probe",
				username: `probe-${id.slice(0, 8)}`,
				createdAt: now,
				updatedAt: now,
			})
			.onConflictDoNothing();
		const [owner] = await tx.select().from(user).where(eq(user.id, id));

		if (owner?.email !== email) throw new Error("Synthetic owner identity conflicts with existing data");
		await tx
			.insert(account)
			.values({
				issuer: "local:credential",
				accountId: id,
				providerId: "credential",
				userId: id,
				password: await hashPassword(password),
				createdAt: now,
				updatedAt: now,
			})
			.onConflictDoNothing();

		await ensureHostProbeActor(tx, id, resource.href);
	});
	console.info("Dedicated synthetic host-probe owner and private consent actor are ready");
} finally {
	await dbPool.close({ timeout: 1 });
}
