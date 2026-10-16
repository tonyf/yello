import { AsyncLocalStorage } from "node:async_hooks";
import type { AppendOperation } from "@server/protocol/directional";
import type { z } from "zod";
import type { DirectionalStore } from "./directional-store";

type AppendAdmission = (input: {
	store: DirectionalStore;
	agentId: string;
	operation: z.infer<typeof AppendOperation>;
}) => Promise<void>;

const admission = new AsyncLocalStorage<AppendAdmission>();

/** Only trusted server dispatch installs a hook; native requests retain their existing append path. */
export function withChatAppendAdmission<T>(authorize: AppendAdmission, run: () => Promise<T>): Promise<T> {
	return admission.run(authorize, run);
}

/** Runs after domain writer/sharing checks, immediately before the irreversible stream append. */
export async function admitChatAppend(input: Parameters<AppendAdmission>[0]) {
	await admission.getStore()?.(input);
}
