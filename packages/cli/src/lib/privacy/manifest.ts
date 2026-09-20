/** Immutable upstream inputs. Model bytes are independent of CLI release versions. */
export const PRIVACY_REVISION = "735a6c28607ee82afc3a670383f41b55266a3b9a";

export const PRIVACY_PROTOCOL = 1;

export const MAX_PRIVACY_INPUT_BYTES = 1024 * 1024;

const modelRevision = "935d86882f4b5dc6e0eef05aae48ae5ba0a82a7a";

const modelBase = `https://huggingface.co/LocalAI-io/privacy-filter-GGUF/resolve/${modelRevision}`;

export const PRIVACY_MODELS = {
	f16: {
		url: `${modelBase}/privacy-filter-f16.gguf`,
		bytes: 2817220096,
		sha256: "eb71312b6b9370d0fe582e576b840567bb06603c4de241c6d899205d1b04dc81",
	},
	q8: {
		url: `${modelBase}/privacy-filter-q8.gguf`,
		bytes: 1637572192,
		sha256: "80efc1803eda7c095a79741d2008c07e2e0a57b01bac8825fbeb448fd097998c",
	},
} as const;

export type PrivacyPrecision = keyof typeof PRIVACY_MODELS;

export function privacyRuntimeName(platform = process.platform) {
	return platform === "win32" ? "yello-privacy.exe" : "yello-privacy";
}

export const PRIVACY_RUNTIME_VERSION = `yello-privacy ${PRIVACY_PROTOCOL} ${PRIVACY_REVISION}`;
