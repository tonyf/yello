import { CliError } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";
import type { ToolBinding } from "./binding";
import { jsonData, type ToolData } from "./result";

type Effect = {
	kind: string;
	context_key: string;
	server_url: string;
	agent_id: string;
	handle: string | undefined;
	requested: ToolData;
	state: "dispatched" | "committed";
	result?: ToolData;
};

/** Records effects before completion checks can discard their original context. */
export class ToolEffects {
	private readonly effects: Effect[] = [];

	track<T>(
		kind: string,
		runtime: Pick<AgentRuntime, "serverUrl"> & { agent: { id: string; handle?: string } },
		binding: { context: Pick<ToolBinding["context"], "key"> },
		requested: T,
	) {
		const effect: Effect = {
			kind,
			context_key: binding.context.key,
			server_url: runtime.serverUrl,
			agent_id: runtime.agent.id,
			handle: runtime.agent.handle,
			requested: jsonData(requested),
			state: "dispatched",
		};

		const dispatched = () => {
			if (!this.effects.includes(effect)) this.effects.push(effect);
		};

		const committed = <R>(result: R) => {
			dispatched();
			effect.state = "committed";
			effect.result = jsonData(result);
		};

		return {
			dispatched,
			committed,
			remote: async <R>(run: (dispatch: () => void) => Promise<R>, receipt?: (result: R) => ToolData) => {
				try {
					const result = await run(dispatched);
					committed(receipt ? receipt(result) : result);

					return result;
				} catch (error) {
					// Hosted API rejection precedes its write. Local coordinator errors have different semantics.
					if (
						error instanceof CliError &&
						error.status !== undefined &&
						error.status >= 400 &&
						error.status < 500 &&
						error.status !== 408
					) {
						const index = this.effects.indexOf(effect);

						if (index >= 0) this.effects.splice(index, 1);
					}

					throw error;
				}
			},
		};
	}

	// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Central exception boundary retains effects after a failed response or completion guard.
	error(cause: unknown) {
		if (!this.effects.length) return cause;

		// The resolved chat and exact send/ACK receipt already identify the earlier chat creation.
		if (
			cause instanceof CliError &&
			cause.code === "delivery_outcome_unknown" &&
			this.effects.every((effect) => effect.kind === "create_chat")
		)
			return cause;
		const unknown = this.effects.some((effect) => effect.state === "dispatched");

		return new CliError(
			"This call changed or may have changed the original context. Inspect these effects before retrying; do not repeat them on a newly selected agent.",
			unknown ? "mutation_outcome_unknown" : "mutation_completion_interrupted",
			undefined,
			{
				effects: this.effects,
				cause:
					cause instanceof CliError
						? { code: cause.code, message: cause.message, details: cause.details }
						: undefined,
			},
		);
	}
}
