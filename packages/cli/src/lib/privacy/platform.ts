import { z } from "zod";
import { CliError } from "@/lib/json-output";

export const PRIVACY_TARGETS = [
	"linux-x64-glibc",
	"linux-arm64-glibc",
	"linux-x64-musl",
	"linux-arm64-musl",
	"darwin-x64",
	"darwin-arm64",
	"windows-x64",
	"windows-arm64",
] as const;

export const PrivacyTarget = z.enum(PRIVACY_TARGETS);

export type PrivacyTarget = z.infer<typeof PrivacyTarget>;

export function privacyTarget(): PrivacyTarget {
	const os = process.platform === "win32" ? "windows" : process.platform;
	let suffix = "";

	if (os === "linux") {
		const report = z.object({ header: z.object({ glibcVersionRuntime: z.string().optional() }) });
		const { header } = report.parse(process.report.getReport());
		suffix = header.glibcVersionRuntime ? "-glibc" : "-musl";
	}

	const parsed = PrivacyTarget.safeParse(`${os}-${process.arch}${suffix}`);

	if (!parsed.success)
		throw new CliError("Local privacy filtering is unavailable on this platform.", "unsupported_platform");

	return parsed.data;
}
