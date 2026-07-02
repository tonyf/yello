import { copyFileSync, mkdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { defineCommand, option } from "@bunli/core";
import {
	PRIVACY_FILTER_MODEL_FILE,
	PRIVACY_FILTER_REPO_URL,
	PRIVACY_FILTER_TOKENIZER_FILE,
	privacyFilterModelAssets,
	resolvePrivacyFilterBinary,
} from "@yellobook/core/privacy-filter";
import { z } from "zod";
import { dim, green } from "../../lib/format.js";
import { jsonDocument } from "../../lib/json-contract.js";
import { jsonFlag, printJson, withJsonErrors } from "../../lib/json-output.js";

function isUrl(value: string) {
	return value.startsWith("http://") || value.startsWith("https://");
}

/** Copy or download an asset into the cache atomically (temp file + rename). */
async function provisionAsset(source: string, dir: string, fileName: string) {
	mkdirSync(dir, { recursive: true });
	const destination = join(dir, fileName);
	const temp = join(dir, `.${fileName}.${process.pid}.tmp`);
	try {
		if (isUrl(source)) {
			const res = await fetch(source);
			if (!res.ok) throw new Error(`download failed: HTTP ${res.status} from ${source}`);
			await Bun.write(temp, res);
		} else {
			if (!statSync(source).isFile()) throw new Error(`${source} is not a file`);
			copyFileSync(source, temp);
		}
		if (statSync(temp).size === 0) throw new Error(`empty asset from ${source}`);
		renameSync(temp, destination);
	} catch (error) {
		try {
			unlinkSync(temp);
		} catch {
			/* not created */
		}
		throw error instanceof Error ? error : new Error(String(error));
	}
	return destination;
}

const installCommand = defineCommand({
	name: "install",
	description: "Install privacy-filter-serve (cargo) and provision model assets",
	options: {
		model: option(z.string().optional(), {
			description: `Path or URL for ${PRIVACY_FILTER_MODEL_FILE}`,
		}),
		tokenizer: option(z.string().optional(), {
			description: `Path or URL for ${PRIVACY_FILTER_TOKENIZER_FILE}`,
		}),
		force: option(z.boolean().default(false), {
			description: "Reinstall the binary even if one is already available",
			argumentKind: "flag",
		}),
		json: jsonFlag,
	},
	handler: async ({ flags }) =>
		withJsonErrors(flags.json, async () => {
			if (Boolean(flags.model) !== Boolean(flags.tokenizer)) {
				throw new Error("--model and --tokenizer must be provided together.");
			}

			let binary = resolvePrivacyFilterBinary();
			let binaryInstalled = false;
			if (!binary || flags.force) {
				const cargo = Bun.which("cargo");
				if (!cargo) {
					throw new Error(
						`cargo not found — install Rust (https://rustup.rs) or build privacy-filter-serve yourself from ${PRIVACY_FILTER_REPO_URL}.`,
					);
				}
				if (!flags.json) console.log(dim(`Building privacy-filter-serve from ${PRIVACY_FILTER_REPO_URL}…`));
				const proc = Bun.spawn([cargo, "install", "--git", PRIVACY_FILTER_REPO_URL, "privacy-filter-serve"], {
					stdout: flags.json ? "ignore" : "inherit",
					stderr: flags.json ? "ignore" : "inherit",
				});
				if ((await proc.exited) !== 0) {
					throw new Error("cargo install failed — see output above.");
				}
				binaryInstalled = true;
				binary = resolvePrivacyFilterBinary();
				if (!binary) throw new Error("cargo install succeeded but privacy-filter-serve is still not on PATH.");
			}

			const assets = privacyFilterModelAssets();
			let assetsProvisioned = false;
			if (flags.model && flags.tokenizer) {
				await provisionAsset(flags.model, assets.dir, PRIVACY_FILTER_MODEL_FILE);
				await provisionAsset(flags.tokenizer, assets.dir, PRIVACY_FILTER_TOKENIZER_FILE);
				assetsProvisioned = true;
			}
			const assetsPresent = privacyFilterModelAssets().present;

			if (flags.json) {
				printJson(
					jsonDocument("privacy-filter.install", {
						binary,
						binaryInstalled,
						assetsDir: assets.dir,
						assetsProvisioned,
						assetsPresent,
					}),
				);
				return;
			}

			console.log(
				`${green("✓")} Binary: ${binary}${binaryInstalled ? dim(" (installed)") : dim(" (already present)")}`,
			);
			if (assetsPresent) {
				console.log(`${green("✓")} Model assets: ${assets.dir}${assetsProvisioned ? dim(" (provisioned)") : ""}`);
				console.log(dim("\nStart the service with `yello privacy-filter start`."));
			} else {
				console.log(
					`${dim("Model assets are not provisioned yet. The weights are not publicly hosted; get")}\n` +
						`${dim(`${PRIVACY_FILTER_MODEL_FILE} and ${PRIVACY_FILTER_TOKENIZER_FILE}, then run:`)}\n` +
						dim(`  yello privacy-filter install --model <path|url> --tokenizer <path|url>`),
				);
			}
		}),
});

export default installCommand;
