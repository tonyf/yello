import path from "node:path";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { reactCompilerOptions } from "./react-compiler.config.ts";

export default defineConfig({
	plugins: [viteReact({ compiler: reactCompilerOptions })],
	resolve: {
		alias: {
			"@": path.resolve(import.meta.dirname, "./src"),
			"#": path.resolve(import.meta.dirname, "./src"),
			"@better-auth/infra/client": path.resolve(import.meta.dirname, "./vitest-stubs/better-auth-infra-client.ts"),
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
