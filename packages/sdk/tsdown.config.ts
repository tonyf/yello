import { defineConfig } from "tsdown";

// Hono's client and the server protocol are bundled so zod is the only runtime
// dependency. Declarations expand the server's route types from inferred signatures;
// the unpublished @yellobook/server root is never imported by the published types.
export default defineConfig({
	entry: ["src/index.ts"],
	format: "esm",
	platform: "neutral",
	dts: true,
	deps: { alwaysBundle: ["hono", /^@yellobook\//], dts: { neverBundle: ["@yellobook/server"] } },
});
