import path from "node:path";
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
	test: { exclude: [...configDefaults.exclude, "integration/**", "scripts/site-routing.test.ts"] },
	resolve: {
		alias: {
			"@server": path.resolve(__dirname, "src"),
		},
	},
});
