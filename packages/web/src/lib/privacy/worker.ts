import { PrivacyCheckError, PrivacyRequest, type PrivacyReply } from "./messages";
import { loadPrivacyModel } from "./model";

let model: Awaited<ReturnType<typeof loadPrivacyModel>> | undefined;

let busy = false;

const reply = (value: PrivacyReply) => self.postMessage(value);

self.onmessage = async (event: MessageEvent<unknown>) => {
	const request = PrivacyRequest.safeParse(event.data);

	if (!request.success) return;
	const { id, content } = request.data;

	if (busy) {
		reply({ id, type: "error", message: "Another privacy check is in progress." });

		return;
	}

	busy = true;

	try {
		if (!model) {
			reply({ id, type: "progress", progress: { stage: "loading" } });
			model = await loadPrivacyModel((progress) => reply({ id, type: "progress", progress }));
		}

		reply({ id, type: "progress", progress: { stage: "checking" } });
		reply({ id, type: "result", report: await model(content) });
	} catch (error) {
		// Runtime errors can include input values; keep them out of UI and telemetry.
		reply({
			id,
			type: "error",
			message:
				error instanceof PrivacyCheckError
					? error.message
					: "The local privacy check could not finish. Check your connection and available memory, then try again. Nothing was sent.",
		});
	} finally {
		busy = false;
	}
};
