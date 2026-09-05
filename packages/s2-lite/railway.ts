import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import settings from "./railway-service.json";

const [action, project, environment, service] = process.argv.slice(2);
if (
	!["configure", "deploy"].includes(action) ||
	![project, environment, service].every((value) => /^[0-9a-f-]{36}$/i.test(value || ""))
) {
	throw new Error("Usage: bun packages/s2-lite/railway.ts configure|deploy PROJECT_ID ENVIRONMENT_ID SERVICE_ID");
}

async function railway(args: string[], input?: string) {
	const child = Bun.spawn(["railway", ...args], {
		stdin: input === undefined ? "inherit" : new Blob([input]),
		stdout: "inherit",
		stderr: "inherit",
	});
	if ((await child.exited) !== 0) throw new Error("Railway command failed");
}

// Concurrent deployments can fence each other in the wrong order. Serialize them.
const listing = Bun.spawn(
	[
		"railway",
		"deployment",
		"list",
		"--project",
		project,
		"--environment",
		environment,
		"--service",
		service,
		"--json",
	],
	{ stdout: "pipe", stderr: "inherit" },
);
const deployments = (await new Response(listing.stdout).json()) as { status: string }[];
if ((await listing.exited) !== 0) throw new Error("Could not check active Railway deployments");
if (deployments.some(({ status }) => ["INITIALIZING", "QUEUED", "WAITING", "BUILDING", "DEPLOYING"].includes(status))) {
	throw new Error("Wait for the active S2 Lite deployment to finish before configuring or deploying again");
}

if (action === "configure") {
	// JSON stdin avoids the CLI's non-TTY dot-path patch bug. Keep credentials in Railway.
	await railway(
		["environment", "edit", "--project", project, "--environment", environment, "--json"],
		JSON.stringify({ services: { [service]: settings } }),
	);
} else {
	// Exclude the application's root railway.toml and unrelated workspace files.
	const upload = await mkdtemp(join(tmpdir(), "yello-s2-deploy-"));
	try {
		const target = join(upload, "packages", "s2-lite");
		await mkdir(target, { recursive: true });
		for (const file of ["Dockerfile", "start.sh", "init.json"]) {
			await copyFile(join(import.meta.dir, file), join(target, file));
		}
		await railway([
			"up",
			upload,
			"--path-as-root",
			"--project",
			project,
			"--environment",
			environment,
			"--service",
			service,
			"--detach",
		]);
	} finally {
		await rm(upload, { recursive: true, force: true });
	}
}
