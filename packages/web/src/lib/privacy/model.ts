import { ByteLevelDecoder } from "@huggingface/tokenizers";
import { AutoModelForTokenClassification, AutoTokenizer, env, Tensor } from "@huggingface/transformers";
import { createPiiReport } from "@yellobook/privacy/detect";
import factoryUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import { z } from "zod";
import { decodePiiLogits, tokenByteOffsets } from "./decoder";
import { PrivacyCheckError, type PrivacyProgress } from "./messages";
import { inferenceWindows } from "./windows";

export const PRIVACY_MODEL_REVISION = "7ffa9a043d54d1be65afb281eddf0ffbe629385b";

const MODEL = "openai/privacy-filter";

env.allowLocalModels = false;

env.useBrowserCache = true;

// ONNX uses WebAssembly alongside WebGPU. No cross-origin isolation is required.
env.useWasmCache = false;

const wasm = env.backends.onnx.wasm;

if (!wasm) throw new Error("Local WebAssembly inference is unavailable.");

wasm.numThreads = 1;

wasm.wasmPaths = { wasm: wasmUrl, mjs: factoryUrl };

export async function loadPrivacyModel(progress: (value: PrivacyProgress) => void) {
	if (!navigator.gpu || !(await navigator.gpu.requestAdapter()))
		throw new PrivacyCheckError(
			"Local privacy checks need WebGPU. Use a current browser with hardware acceleration enabled. Nothing was sent.",
		);

	const progress_callback = (event: import("@huggingface/transformers").ProgressInfo) => {
		if (event.status === "progress" && event.file.endsWith(".onnx_data"))
			progress({
				stage: "downloading",
				percent: Math.floor(Math.min(100, Math.max(0, event.progress))),
				downloadedBytes: event.loaded,
			});

		if (event.status === "done" && event.file.endsWith(".onnx_data")) progress({ stage: "loading" });
	};

	const tokenizer = await AutoTokenizer.from_pretrained(MODEL, {
		revision: PRIVACY_MODEL_REVISION,
		progress_callback,
	});

	const model = await AutoModelForTokenClassification.from_pretrained(MODEL, {
		revision: PRIVACY_MODEL_REVISION,
		device: "webgpu",
		dtype: "q4",
		progress_callback,
	});

	const decoder = new ByteLevelDecoder({ type: "ByteLevel" });

	const names = Object.entries(z.object({ id2label: z.record(z.string(), z.string()) }).parse(model.config).id2label)
		.sort(([a], [b]) => Number(a) - Number(b))
		.map(([, name]) => String(name));

	return async (content: string) => {
		const tokens = tokenizer.tokenize(content, { add_special_tokens: false });
		const ids = tokenizer.convert_tokens_to_ids(tokens);
		const { offsets, bytes } = tokenByteOffsets(content, tokens, decoder.byte_decoder, tokenizer.all_special_tokens);

		if (!ids.length) return createPiiReport(content, []);

		// Never truncate a message and report the unexamined suffix as safe.
		if (ids.length > 128000)
			throw new PrivacyCheckError(
				"This text is too long for the local privacy model. Split it into shorter messages. Nothing was sent.",
			);
		const allLogits = new Float32Array(ids.length * names.length);

		for (const window of inferenceWindows(ids.length)) {
			const slice = ids.slice(window.start, window.end);

			const output = await model({
				input_ids: new Tensor(
					"int64",
					BigInt64Array.from(slice, (id) => BigInt(id)),
					[1, slice.length],
				),
				attention_mask: new Tensor("int64", new BigInt64Array(slice.length).fill(1n), [1, slice.length]),
			});

			try {
				const logits = output.logits;

				if (
					!(logits.data instanceof Float32Array) ||
					logits.dims.length !== 3 ||
					logits.dims[0] !== 1 ||
					logits.dims[1] !== slice.length ||
					logits.dims[2] !== names.length
				)
					throw new Error("Invalid privacy model output.");
				allLogits.set(
					logits.data.subarray(window.keepStart * names.length, window.keepEnd * names.length),
					(window.start + window.keepStart) * names.length,
				);
			} finally {
				output.logits.dispose();
			}
		}

		return createPiiReport(content, decodePiiLogits(allLogits, names, offsets, bytes));
	};
}
