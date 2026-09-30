import { z } from "zod";

export const ToolArguments = z.record(z.string(), z.json());

export type ToolArguments = z.infer<typeof ToolArguments>;

export const ToolData = z.json();

export type ToolData = z.infer<typeof ToolData>;

/** Serialize optional service fields exactly once at the transport boundary. */
export function jsonData<T>(value: T): ToolData {
	return ToolData.parse(JSON.parse(JSON.stringify(value)));
}
