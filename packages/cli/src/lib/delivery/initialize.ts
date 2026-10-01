import type { YelloApi } from "@/lib/api";
import { CliError } from "@/lib/json-output";
import { DeliveryCoordinator } from "./coordinator";
import type { NativeAdapter } from "./offer";

export type DeliveryApi = Pick<
	YelloApi,
	"inspectDelivery" | "claimWriter" | "appendOperation" | "checkWriter" | "stream" | "detectPii"
>;

export type WriterReview = { owner: string; tail: string };

export type CoordinatorOptions = {
	chatId: string;
	contextKey: string;
	api: DeliveryApi;
	adapter?: NativeAdapter;
	commandPrefix: string;
	assertCurrent(): void;
	/** Check admission before claiming; a successful claim must survive later preference changes. */
	beforeClaim?(): void;
	validateInspection?(inspection: Awaited<ReturnType<DeliveryApi["inspectDelivery"]>>): void;
	onInspect?(): void;
	onClaim?(): void;
	onClaimed?(): void;
	receivingAllowed?(): boolean;
	review?: WriterReview;
	inspection?: Awaited<ReturnType<DeliveryApi["inspectDelivery"]>>;
	onFenced?(): void;
	classifyConflict?: boolean;
	now?: () => number;
	onBufferedChange?(delta: number): void;
};

export async function initializeCoordinator(options: CoordinatorOptions) {
	const { api, chatId, assertCurrent } = options;
	assertCurrent();

	if (!options.inspection) options.onInspect?.();
	const inspection = options.inspection ?? (await api.inspectDelivery(chatId));
	assertCurrent();
	options.validateInspection?.(inspection);
	assertReviewed(inspection, options.contextKey, options.review, options.classifyConflict);
	options.beforeClaim?.();
	options.onClaim?.();

	const owner = await claim(api, chatId, {
		ownerId: crypto.randomUUID(),
		context: options.contextKey,
		generation: inspection.own.generation,
		expectedOwnerId: inspection.owner?.ownerId ?? null,
		expectedPosition: inspection.tail,
		reviewed: true,
	});

	options.onClaimed?.();

	try {
		assertCurrent();
	} catch (error) {
		throw uncertainRecovery(error, chatId);
	}

	return new DeliveryCoordinator(
		chatId,
		inspection,
		{ ...owner.owner, nextPosition: owner.nextPosition },
		(input) => {
			assertCurrent();

			return api.appendOperation(chatId, input);
		},
		async (proof, signal) => {
			assertCurrent();

			try {
				await api.checkWriter(chatId, proof, signal);
			} catch (error) {
				if (error instanceof CliError && error.code === "writer_fenced") options.onFenced?.();
				throw error;
			}
		},
		options.adapter,
		options.commandPrefix,
		(content, signal) => api.detectPii(content, signal),
		options.now ?? Date.now,
		assertCurrent,
		options.receivingAllowed,
		options.onBufferedChange,
	);
}

export function assertReviewed(
	inspection: Awaited<ReturnType<DeliveryApi["inspectDelivery"]>>,
	contextKey: string,
	review?: WriterReview,
	classifyConflict = false,
) {
	if (!inspection.owner && inspection.tail === "0" && !review) return;

	if (review?.owner === (inspection.owner?.ownerId ?? "unowned") && review?.tail === inspection.tail) return;
	const conflict = classifyConflict && inspection.owner && inspection.owner.context !== contextKey;
	throw new CliError(
		"Inspect recent operations and the owner context, then recover with the exact reviewed owner and tail.",
		conflict ? "ownership_conflict" : "startup_review_required",
		undefined,
		{ ownerId: inspection.owner?.ownerId ?? "unowned", context: inspection.owner?.context, tail: inspection.tail },
	);
}

async function claim(api: DeliveryApi, chatId: string, input: Parameters<DeliveryApi["claimWriter"]>[1]) {
	try {
		return await api.claimWriter(chatId, input);
	} catch (error) {
		if (error instanceof CliError && [400, 401, 403, 404].includes(error.status ?? 0)) throw error;
		throw new CliError(
			"Writer claim requires inspection before another attempt.",
			"fence_installation_requires_inspection",
		);
	}
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- A writer claim succeeded before a completion guard failed.
export function uncertainRecovery(error: unknown, chatId: string) {
	return new CliError(
		"The writer claim may have completed. Inspect this chat before another recovery.",
		"fence_installation_requires_inspection",
		undefined,
		{ chat_id: chatId, cause: error instanceof CliError ? error.code : "completion_failed" },
	);
}
