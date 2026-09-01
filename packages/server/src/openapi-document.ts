type JsonObject = Record<string, unknown>;

function upgradeTupleSchemas(value: unknown): void {
	if (Array.isArray(value)) {
		for (const item of value) upgradeTupleSchemas(item);
		return;
	}
	if (!value || typeof value !== "object") return;

	const object = value as JsonObject;
	if (Array.isArray(object.items)) {
		object.prefixItems = object.items;
		delete object.items;
		if ("additionalItems" in object) {
			object.items = object.additionalItems;
			delete object.additionalItems;
		}
	}

	for (const child of Object.values(object)) upgradeTupleSchemas(child);
}

/** Upgrade draft-07 tuple keywords emitted by schema resolvers to OpenAPI 3.1's JSON Schema dialect. */
export function normalizeOpenApi31Tuples<T>(document: T): T {
	upgradeTupleSchemas(document);
	return document;
}
