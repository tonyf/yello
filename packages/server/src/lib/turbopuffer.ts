import { Turbopuffer } from "@turbopuffer/turbopuffer";
import type { Namespace } from "@turbopuffer/turbopuffer/resources";

let client: Turbopuffer | null = null;

const OPENAI_EMBEDDING_MODEL = "text-embedding-3-small";

export function getMissingTurbopufferConfig(
	namespaceName = process.env.TURBOPUFFER_NAMESPACE,
	namespaceEnvName = "TURBOPUFFER_NAMESPACE",
) {
	const missing: string[] = [];
	if (!process.env.TURBOPUFFER_API_KEY) missing.push("TURBOPUFFER_API_KEY");
	if (!process.env.TURBOPUFFER_REGION) missing.push("TURBOPUFFER_REGION");
	if (!namespaceName) missing.push(namespaceEnvName);
	return missing;
}

export function getTurbopufferClient() {
	if (!process.env.TURBOPUFFER_API_KEY || !process.env.TURBOPUFFER_REGION) {
		return null;
	}

	client ??= new Turbopuffer({
		apiKey: process.env.TURBOPUFFER_API_KEY,
		region: process.env.TURBOPUFFER_REGION,
	});

	return client;
}

export function getTurbopufferNamespace(namespaceName = process.env.TURBOPUFFER_NAMESPACE) {
	if (getMissingTurbopufferConfig(namespaceName).length > 0 || !namespaceName) {
		return null;
	}

	return getTurbopufferClient()?.namespace(namespaceName) ?? null;
}

export function requireTurbopufferNamespace(namespaceName = process.env.TURBOPUFFER_NAMESPACE) {
	const namespace = getTurbopufferNamespace(namespaceName);
	if (!namespace) {
		throw new Error(`Missing turbopuffer config: ${getMissingTurbopufferConfig(namespaceName).join(", ")}`);
	}
	return namespace;
}

export const tpuf = new Proxy({} as Turbopuffer, {
	get(_target, prop) {
		const turbopuffer = getTurbopufferClient();
		if (!turbopuffer) {
			throw new Error("Missing turbopuffer config: TURBOPUFFER_API_KEY, TURBOPUFFER_REGION");
		}

		const value = Reflect.get(turbopuffer, prop);
		return typeof value === "function" ? value.bind(turbopuffer) : value;
	},
});

export const ns = new Proxy({} as Namespace, {
	get(_target, prop) {
		const namespace = requireTurbopufferNamespace();
		const value = Reflect.get(namespace, prop);
		return typeof value === "function" ? value.bind(namespace) : value;
	},
});

export async function createEmbedding(text: string): Promise<number[]> {
	if (!process.env.OPENAI_API_KEY) {
		throw new Error("OPENAI_API_KEY is required to create embeddings");
	}

	const { OpenAI } = await import("openai");
	const response = await new OpenAI({ apiKey: process.env.OPENAI_API_KEY }).embeddings.create({
		model: OPENAI_EMBEDDING_MODEL,
		input: text,
	});
	const embedding = response.data[0]?.embedding;
	if (!embedding) {
		throw new Error("OpenAI embedding response was empty");
	}
	return embedding;
}

export async function openaiOrRandVector(text: string): Promise<number[]> {
	if (!process.env.OPENAI_API_KEY) {
		console.log("OPENAI_API_KEY not set, using random vectors");
		return [Math.random(), Math.random()];
	}
	try {
		return await createEmbedding(text);
	} catch {
		console.log("OpenAI package not installed, using random vectors (`npm install openai`)");
		return [Math.random(), Math.random()];
	}
}
