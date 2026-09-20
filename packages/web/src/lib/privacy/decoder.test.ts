import { ByteLevelDecoder } from "@huggingface/tokenizers";
import { readPiiReport } from "@yellobook/privacy";
import { createPiiReport } from "@yellobook/privacy/detect";
import { MODEL_LABELS } from "@yellobook/privacy/model";
import { expect, test } from "vitest";
import { decodePiiLogits, tokenByteOffsets } from "./decoder";

const labels = ["O", ...MODEL_LABELS.flatMap((label) => ["B", "I", "E", "S"].map((tag) => `${tag}-${label}`))];

test.each(["é", "😊"])("widens a detected byte inside %s to a valid whole-character report", async (text) => {
	const bytes = new TextEncoder().encode(text);
	const offsets: [number, number][] = [...bytes].map((_, i) => [i, i + 1]);

	for (let selected = 0; selected < bytes.length; selected++) {
		const logits = new Float32Array(bytes.length * labels.length).fill(-10);

		for (let token = 0; token < bytes.length; token++) {
			const label = token === selected ? "S-private_person" : "O";
			logits[token * labels.length + labels.indexOf(label)] = 10;
		}

		const spans = decodePiiLogits(logits, labels, offsets, bytes);
		expect(spans).toEqual([{ category: "person", start: 0, end: bytes.length }]);
		const report = await createPiiReport(text, spans);
		expect(await readPiiReport(text, report)).toEqual([
			{ category: "person", start: 0, end: bytes.length, value: text },
		]);
	}
});

test("reconstructs exact bytes from real byte-decoder values, including split Unicode and repeated text", () => {
	const decoder = new ByteLevelDecoder({ type: "ByteLevel" });
	const inverse = new Map(Object.entries(decoder.byte_decoder).map(([character, byte]) => [Number(byte), character]));
	const text = "😊 Alice Alice <|endoftext|>";
	const prefix = new TextEncoder().encode("😊 Alice Alice ");
	const tokens = [...prefix].map((byte) => inverse.get(byte)!);
	tokens.push("<|endoftext|>");
	const { offsets, bytes } = tokenByteOffsets(text, tokens, decoder.byte_decoder, ["<|endoftext|>"]);
	const alice = bytes.subarray(offsets[5][0], offsets[9][1]);
	expect(new TextDecoder().decode(alice)).toBe("Alice");
	expect(offsets.at(-1)?.[1]).toBe(new TextEncoder().encode(text).length);
	expect(() => tokenByteOffsets(text, tokens.slice(1), decoder.byte_decoder, [])).toThrow("offsets");
});

test("decodes coherent BIOES spans and trims token whitespace without merging adjacent people", () => {
	const path = ["B-private_person", "E-private_person", "S-private_person"];
	const logits = new Float32Array(path.length * labels.length).fill(-10);
	path.forEach((label, i) => {
		logits[i * labels.length + labels.indexOf(label)] = 10;
	});
	expect(
		decodePiiLogits(
			logits,
			labels,
			[
				[0, 6],
				[6, 12],
				[12, 16],
			],
			new TextEncoder().encode(" Alice Smith Bob"),
		),
	).toEqual([
		{ category: "person", start: 1, end: 12 },
		{ category: "person", start: 13, end: 16 },
	]);
});

test("rejects nonfinite scores and incompatible labels instead of producing an empty report", () => {
	const logits = new Float32Array(labels.length);
	logits[1] = NaN;
	expect(() => decodePiiLogits(logits, labels, [[0, 1]], new Uint8Array([65]))).toThrow("scores");
	expect(() => decodePiiLogits(logits, ["O"], [[0, 1]], new Uint8Array([65]))).toThrow("labels");
});

test("does not emit a dangling begin or continuation tag", () => {
	for (const tag of ["B-private_person", "I-private_person", "E-private_person"]) {
		const logits = new Float32Array(labels.length).fill(-10);
		logits[labels.indexOf(tag)] = 10;
		logits[0] = 1;
		expect(decodePiiLogits(logits, labels, [[0, 1]], new Uint8Array([65]))).toEqual([]);
	}
});
