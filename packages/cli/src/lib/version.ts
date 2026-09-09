import packageMetadata from "../../package.json" with { type: "json" };

export type CliDistribution = "npm" | "standalone" | "source";

export const CLI_VERSION = packageMetadata.version;

/** Release executables bake the libc they were compiled against; source runs assume glibc first. */
export const CLI_LIBC: "glibc" | "musl" = typeof YELLO_LIBC === "string" && YELLO_LIBC === "musl" ? "musl" : "glibc";

export const CLI_DISTRIBUTION: CliDistribution =
	typeof YELLO_DISTRIBUTION === "string" && (YELLO_DISTRIBUTION === "npm" || YELLO_DISTRIBUTION === "standalone")
		? YELLO_DISTRIBUTION
		: "source";
