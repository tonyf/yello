import packageMetadata from "../../package.json" with { type: "json" };

export type CliDistribution = "npm" | "standalone" | "source";

export const CLI_VERSION = packageMetadata.version;

export const CLI_DISTRIBUTION: CliDistribution =
	typeof YELLO_DISTRIBUTION === "string" && (YELLO_DISTRIBUTION === "npm" || YELLO_DISTRIBUTION === "standalone")
		? YELLO_DISTRIBUTION
		: "source";
