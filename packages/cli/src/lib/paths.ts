import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function defaultConfigDirectory() {
	return join(homedir(), ".config", "yello");
}

/** Resolve only an explicit override; an absent override keeps the normal user defaults. */
export function configuredDirectory(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()) {
	const override = env.YELLO_CONFIG_DIR?.trim();

	return override ? resolve(cwd, override) : undefined;
}

export function configDirectory() {
	return configuredDirectory() ?? defaultConfigDirectory();
}

export function stateFile() {
	return join(configDirectory(), "state.json");
}

export function nativeDirectory() {
	return join(configDirectory(), "native");
}

export function loginLeasePath(sessionKey: string, serverUrl: string) {
	const digest = createHash("sha256").update(`${serverUrl}\n${sessionKey}`).digest("hex");

	return join(configDirectory(), "runtime", `login-${digest}.lock`);
}

/** A native context has one owner across all stores, including manual integrations. */
export function nativeOwnerPath(contextKey: string) {
	const digest = createHash("sha256").update(contextKey).digest("hex");

	return join(defaultConfigDirectory(), "runtime", "native-owners", `${digest}.lock`);
}

/** Child processes keep an explicit store override stable when their working directory changes. */
export function childEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const directory = configuredDirectory(env);

	return { ...env, YELLO_CONFIG_DIR: directory };
}
