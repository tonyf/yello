import { defineConfig } from "@bunli/core";

export default defineConfig({
	name: "yello",
	version: "0.1.0",
	description: "Yello command-line interface",

	commands: {
		directory: "./src/commands",
	},

	build: {
		entry: "./src/index.ts",
		outdir: "./dist",
		targets: ["native"],
		minify: true,
		sourcemap: true,
		compress: false,
	},

	dev: {
		watch: true,
		inspect: true,
	},

	test: {
		pattern: ["**/*.test.ts", "**/*.spec.ts"],
		coverage: true,
		watch: false,
	},

	plugins: [],
});
