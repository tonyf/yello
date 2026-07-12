import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: {
			"@": path.resolve(__dirname, "./src"),
			"#": path.resolve(__dirname, "./src"),
			"@better-auth/infra/client": path.resolve(__dirname, "./vitest-stubs/better-auth-infra-client.ts"),
		},
	},
	test: {
		projects: [
			{
				extends: true,
				test: {
					name: "unit",
					include: ["src/**/*.test.ts"],
					environment: "node",
				},
			},
			{
				extends: true,
				test: {
					name: "dom",
					include: ["src/**/*.test.tsx"],
					environment: "jsdom",
					setupFiles: ["./vitest.setup.ts"],
				},
			},
		],
	},
});
