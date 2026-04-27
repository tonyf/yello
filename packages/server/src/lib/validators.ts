import type { Context } from "hono";

export function validationHook(result: { success: boolean; issues?: ReadonlyArray<{ message: string }> }, c: Context) {
	if (!result.success) {
		return c.json({ error: result.issues?.[0]?.message ?? "Validation failed" }, 400);
	}
}
