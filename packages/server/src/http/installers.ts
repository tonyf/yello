import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "./types";

const INSTALLER_ROOT = fileURLToPath(new URL("../../../web/public/", import.meta.url));

export function createInstallerRoutes(installerRoot = INSTALLER_ROOT) {
	return new Hono<AppEnv>({ strict: false }).on(
		"GET",
		[
			"/install.sh",
			"/install.ps1",
			"/onboarding.md",
			"/onboarding/codex.md",
			"/onboarding/claude.md",
			"/onboarding/pi.md",
			"/onboarding/hermes.md",
		],
		async (c) => {
			const name = c.req.path.replace(/\/$/, "").slice(1);

			try {
				const script = await readFile(join(installerRoot, name), "utf8");
				c.header("Content-Type", "text/plain; charset=utf-8");
				c.header("Cache-Control", "no-cache");

				return c.body(script);
			} catch (error) {
				if (z.object({ code: z.string() }).safeParse(error).data?.code === "ENOENT") return c.notFound();
				throw error;
			}
		},
	);
}

export const installerRoutes = createInstallerRoutes();
