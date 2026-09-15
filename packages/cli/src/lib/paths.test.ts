import { afterEach, expect, test } from "bun:test";
import { existsSync, realpathSync, mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configuredDirectory } from "./paths";

const directories: string[] = [];

afterEach(() => {
	for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

test("configuration overrides are optional and relative paths resolve against the caller", () => {
	expect(configuredDirectory({}, "/work")).toBeUndefined();
	expect(configuredDirectory({ YELLO_CONFIG_DIR: " \t " }, "/work")).toBeUndefined();
	expect(configuredDirectory({ YELLO_CONFIG_DIR: " local state " }, "/work")).toBe("/work/local state");
	expect(configuredDirectory({ YELLO_CONFIG_DIR: "/custom/state" }, "/work")).toBe("/custom/state");
});

test("fresh default lookup ignores both old stores and all adapters share the new file", async () => {
	const directory = mkdtempSync(join(tmpdir(), "yello-default-home-"));
	directories.push(directory);
	const oldHuman = join(directory, ".yello", "credentials.json");
	const oldAgent = join(directory, ".config", "yello", "agent-auth-v2", "state.json");

	for (const file of [oldHuman, oldAgent]) {
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, "old state must not be read");
	}

	const source = `
import { FileAgentStorage } from ${JSON.stringify(join(import.meta.dir, "agent-storage.ts"))};
import { FileHumanCredentialStorage } from ${JSON.stringify(join(import.meta.dir, "human-auth-storage.ts"))};
import { configDirectory, stateFile, nativeDirectory, nativeOwnerPath, childEnvironment } from ${JSON.stringify(join(import.meta.dir, "paths.ts"))};
const agent = new FileAgentStorage();
const human = new FileHumanCredentialStorage();
if (await agent.getHostIdentity() !== null || human.get("https://yello.sh") !== null) throw new Error("not empty");
human.set("https://yello.sh", { accessToken: "fixture-human", tokenType: "Bearer", expiresAt: "later" });
agent.setSession("codex:one", "runtime", "https://yello.sh");
const owner = nativeOwnerPath("codex:one");
process.env.YELLO_CONFIG_DIR = "alternate store";
const env = childEnvironment();
const expected = configDirectory();
process.env.YELLO_CONFIG_DIR = env.YELLO_CONFIG_DIR;
process.chdir("/");
console.log(JSON.stringify({ human: human.file, agent: agent.file, owner,
 override: env.YELLO_CONFIG_DIR, expected, otherOwner: nativeOwnerPath("codex:one"),
 state: stateFile(), native: nativeDirectory() }));`;

	const child = Bun.spawn([process.execPath, "--eval", source], {
		cwd: directory,
		env: { ...process.env, HOME: directory, YELLO_CONFIG_DIR: undefined, YELLO_SERVER_URL: undefined },
		stdout: "pipe",
		stderr: "pipe",
	});

	const output = JSON.parse(await new Response(child.stdout).text());
	expect(await child.exited, await new Response(child.stderr).text()).toBe(0);
	const file = join(directory, ".config", "yello", "state.json");
	expect(output.human).toBe(file);
	expect(output.agent).toBe(file);
	expect(output.owner).toBe(output.otherOwner);
	expect(output.owner).toStartWith(join(directory, ".config", "yello", "runtime", "native-owners"));
	expect(output.override).toBe(join(realpathSync(directory), "alternate store"));
	expect(output.override).toBe(output.expected);
	expect(output.state).toBe(join(output.expected, "state.json"));
	expect(output.native).toBe(join(output.expected, "native"));
	expect(existsSync(file)).toBe(true);
	const saved = JSON.parse(readFileSync(file, "utf8"));
	expect(saved.humanCredentials["https://yello.sh"].accessToken).toBe("fixture-human");
	expect(Object.values(saved.agent.sessions)).toHaveLength(1);

	for (const legacy of [oldHuman, oldAgent]) expect(readFileSync(legacy, "utf8")).toBe("old state must not be read");
});

test("different state roots cannot claim the same native context across processes", async () => {
	const directory = mkdtempSync(join(tmpdir(), "yello-native-owner-home-"));
	directories.push(directory);
	const module = join(import.meta.dir, "hooks/native-owner.ts");

	const contender = `import { claimNativeContext } from ${JSON.stringify(module)};
try { claimNativeContext("codex:shared"); process.exit(1); }
catch (error) { if (error.code !== "native_session_in_use") throw error; }`;

	const source = `import { claimNativeContext } from ${JSON.stringify(module)};
const release = claimNativeContext("codex:shared");
try {
 const child = Bun.spawnSync([process.execPath, "--eval", ${JSON.stringify(contender)}], {
  env: { ...process.env, YELLO_CONFIG_DIR: ${JSON.stringify(join(directory, "other store"))} }
 });
 if (child.exitCode !== 0) throw new Error(child.stderr.toString() || "Duplicate native owner");
} finally { release(); }
process.env.YELLO_CONFIG_DIR = ${JSON.stringify(join(directory, "other store"))};
claimNativeContext("codex:shared")();`;

	const child = Bun.spawn([process.execPath, "--eval", source], {
		env: { ...process.env, HOME: directory, YELLO_CONFIG_DIR: join(directory, "first store") },
		stdout: "pipe",
		stderr: "pipe",
	});

	expect(await child.exited, await new Response(child.stderr).text()).toBe(0);
});
