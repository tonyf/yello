import { defineConfig } from "@playwright/test";

/**
 * E2E golden path against a running Yello stack (server serving the built web app).
 * Point E2E_BASE_URL at the server (default http://localhost:3000) and DATABASE_URL at its
 * Postgres (used to flip email verification, standing in for the mailbox hop).
 * See e2e/README.md and .github/workflows/e2e.yml.
 */
export default defineConfig({
	testDir: ".",
	timeout: 60_000,
	retries: process.env.CI ? 1 : 0,
	workers: 1, // specs share one account/org and run in order
	reporter: process.env.CI ? [["github"], ["list"]] : [["list"]],
	use: {
		baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
		trace: "retain-on-failure",
		screenshot: "only-on-failure",
	},
});
