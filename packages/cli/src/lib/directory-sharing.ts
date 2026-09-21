import { lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { CliError } from "./json-output";
import { acquireProcessLease } from "./process-lease";

export const AgentSharing = z
	.object({
		visibility: z.enum(["private", "organization", "public"]),
		organizationId: z.uuid().nullable().default(null),
	})
	.refine((value) => value.visibility !== "organization" || value.organizationId !== null, {
		message: "Organization visibility requires an organization ID.",
	});

export type AgentSharing = z.infer<typeof AgentSharing>;

export type DirectorySharing = { path: string; sharing: AgentSharing | null };

const limit = 65536;

function configPath(directory: string): string {
	const path = join(directory, ".yello");

	try {
		if (!lstatSync(path).isDirectory()) throw new Error("Invalid config directory");
	} catch (error) {
		if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
			throw new CliError(".yello must be a directory, not a symbolic link or file.", "invalid_directory_config");
	}

	return join(path, "config.json");
}

function contents(path: string): string | null {
	try {
		const stat = lstatSync(path);

		if (!stat.isFile() || stat.size > limit) throw new Error("Invalid config file");

		return readFileSync(path, "utf8");
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
		throw new CliError("The directory config must be a regular file of at most 64 KiB.", "invalid_directory_config");
	}
}

function parse(text: string | null) {
	try {
		const document = z.record(z.string(), z.json()).parse(JSON.parse(text ?? "{}"));

		return { document, sharing: document.agent === undefined ? null : AgentSharing.parse(document.agent) };
	} catch {
		throw new CliError(
			"Fix agent.visibility and agent.organizationId in .yello/config.json.",
			"invalid_directory_config",
		);
	}
}

/** Only this physical directory applies; parent directories never widen sharing. */
export function readDirectorySharing(directory: string): DirectorySharing {
	const path = realpathSync(directory);

	return { path, sharing: parse(contents(configPath(path))).sharing };
}

/** Called only by the explicit defaults command, after the user chooses to save. */
export function saveDirectorySharing(
	directory: string,
	sharing: AgentSharing,
	onSaved?: (result: DirectorySharing) => void,
): DirectorySharing {
	const value = AgentSharing.parse(sharing);
	const path = realpathSync(directory);
	const target = configPath(path);

	const release = acquireProcessLease(
		`${target}.lock`,
		new CliError("Another process is updating this directory default. Retry the command.", "directory_config_busy"),
	);

	const temporary = `${target}.${crypto.randomUUID()}.tmp`;

	try {
		const original = contents(target);
		const { document } = parse(original);
		const previous = z.record(z.string(), z.json()).parse(document.agent ?? {});
		const next = `${JSON.stringify({ ...document, agent: { ...previous, ...value } }, null, 2)}\n`;

		if (Buffer.byteLength(next) > limit)
			throw new CliError("The directory config exceeds 64 KiB.", "invalid_directory_config");
		writeFileSync(temporary, next, { mode: 0o600, flag: "wx" });

		if (contents(target) !== original)
			throw new CliError("The directory config changed. Retry the command.", "directory_config_changed");
		renameSync(temporary, target);
		onSaved?.({ path, sharing: value });

		return { path, sharing: value };
	} finally {
		try {
			unlinkSync(temporary);
		} catch {
			/* Already renamed. */
		}

		release();
	}
}
