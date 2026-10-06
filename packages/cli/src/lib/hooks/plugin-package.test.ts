import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/server/validators/ajv";
import mcpSchema from "./fixtures/agent-plugins/mcp.schema.json";
import pluginSchema from "./fixtures/agent-plugins/plugin.schema.json";

const root = join(import.meta.dir, "../../../skill");

const read = (path: string) => JSON.parse(readFileSync(join(root, path), "utf8"));

const portableManifest = () => read("../plugin/plugin.json");

const portableMcp = () => read("../plugin/mcp.json");

// Canonical Agent Plugins 1.0 schemas retrieved from agent-plugins.org on 2026-09-30.
const validator = new AjvJsonSchemaValidator();

test("portable package validates against the official manifest and transport schemas", () => {
	expect(validator.getValidator(pluginSchema)(portableManifest()).valid).toBe(true);
	expect(validator.getValidator(mcpSchema)(portableMcp()).valid).toBe(true);
	expect(
		validator.getValidator(mcpSchema)({
			...portableMcp(),
			mcpServers: { yello: { ...portableMcp().mcpServers.yello, startup_timeout_sec: 120 } },
		}).valid,
	).toBe(false);
});

test("portable identity and MCP command retain compatibility hooks and runtime version", () => {
	const portable = portableManifest();
	const codex = read(".codex-plugin/plugin.json");
	const claude = read(".claude-plugin/plugin.json");
	const mcp = portableMcp().mcpServers.yello;

	// Codex 0.155.1 ignores lifecycle hooks whenever a root portable manifest is present.
	expect(existsSync(join(root, "plugin.json"))).toBe(false);
	expect(portable.extensions?.["com.openai"]).toBeUndefined();
	expect([codex.name, claude.name]).toEqual([portable.name, portable.name]);
	expect([codex.version, claude.version]).toEqual([portable.version, portable.version]);
	expect(mcp.type).toBe("stdio");
	expect(mcp.cwd).toBe("./");
	expect(mcp.args).toEqual(codex.mcpServers.yello.args);
	expect(codex.mcpServers.yello.startup_timeout_sec).toBe(120);
	expect(mcp.env).toBeUndefined();
	expect(codex.interface.shortDescription.length).toBeLessThanOrEqual(30);

	for (const path of [codex.hooks, claude.hooks, codex.onboardingSkill, mcp.args[0]]) {
		expect(path.startsWith("./")).toBe(true);
		expect(path).not.toContain("..");
		expect(existsSync(join(root, path))).toBe(true);
	}
});
