import { z } from "zod";

// Preserve host extension settings, including dates and special numbers supported by TOML.
type HostSetting = string | number | boolean | null | Date | HostSetting[] | { [key: string]: HostSetting };

const hostSetting: z.ZodType<HostSetting> = z.lazy(() =>
	z.union([
		z.string(),
		z.number(),
		z.nan(),
		z.literal(Infinity),
		z.literal(-Infinity),
		z.boolean(),
		z.null(),
		z.date(),
		z.array(hostSetting),
		z.record(z.string(), hostSetting),
	]),
);

export const HostConfig = z.record(z.string(), hostSetting);

export type HostConfig = z.infer<typeof HostConfig>;

export function isHostConfig(value: unknown): value is HostConfig {
	return HostConfig.safeParse(value).success;
}
