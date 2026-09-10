type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

function upgradeTupleSchemas(value: JsonValue): void {
	if (Array.isArray(value)) {
		for (const item of value) upgradeTupleSchemas(item);

		return;
	}

	if (value === null || Object(value) !== value) return;

	// SAFETY: Arrays returned above, and Object(value) identity excludes primitives, leaving JSON objects.
	const object = value as { [key: string]: JsonValue };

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
	// SAFETY: Callers supply generated OpenAPI JSON; traversal only changes JSON Schema tuple keywords.
	upgradeTupleSchemas(document as JsonValue);

	return document;
}
