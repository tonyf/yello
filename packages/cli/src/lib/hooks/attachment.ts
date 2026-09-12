import { z } from "zod";
import { CliError } from "@/lib/json-output";

/** Connection metadata only: credentials and delivery progress remain in their existing stores. */
export const NativeAttachment = z.object({
	version: z.literal(1),
	kind: z.literal("native-attachment"),
	contextKey: z.string().min(1),
	serverUrl: z.string().min(1),
	assignmentRevision: z.string().min(1),
	identity: z.object({
		agentId: z.string().min(1),
		serverUrl: z.string().min(1),
		handle: z.string().min(1),
		profileId: z.string().min(1),
		updatedAt: z.string(),
		name: z.string().optional(),
		kind: z.enum(["persistent", "ephemeral"]).optional(),
		assignmentRevision: z.string().optional(),
	}),
	connection: z.object({ registration: z.string().min(1), generation: z.uuid() }),
});

export type NativeAttachment = z.infer<typeof NativeAttachment>;

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- The saved attachment is untrusted; this boundary validates it with NativeAttachment before returning a domain value.
export function parseNativeAttachment(value: unknown, contextKey: string): NativeAttachment {
	const parsed = NativeAttachment.safeParse(value);

	if (
		!parsed.success ||
		parsed.data.contextKey !== contextKey ||
		parsed.data.serverUrl !== parsed.data.identity.serverUrl
	)
		throw new CliError(
			"Saved native attachment is invalid. Inspect the session before attaching it again.",
			"invalid_native_attachment",
		);

	return parsed.data;
}
