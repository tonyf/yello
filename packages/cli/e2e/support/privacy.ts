import { open } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { PrivacySettings } from "../../src/lib/privacy/assets";
import { PRIVACY_MODELS } from "../../src/lib/privacy/manifest";

/** Transport tests use the framed helper fixture; privacy.e2e verifies real model inference. */
export async function createPrivacyFixture(root: string): Promise<PrivacySettings> {
	const runtimePath = join(root, process.platform === "win32" ? "privacy-fixture.exe" : "privacy-fixture");

	const result = await Bun.build({
		entrypoints: [resolve(import.meta.dir, "../../src/lib/privacy/fixtures/worker.ts")],
		compile: { outfile: runtimePath },
		format: "esm",
	});

	if (!result.success) throw new Error("Could not compile the privacy worker fixture.");
	const modelPath = join(root, "privacy-fixture.gguf");
	const model = PRIVACY_MODELS.q8;
	const file = await open(modelPath, "w");

	try {
		await file.truncate(model.bytes);
	} finally {
		await file.close();
	}

	return { version: 1, precision: "q8", runtimePath, modelPath, modelSha256: model.sha256, modelBytes: model.bytes };
}
