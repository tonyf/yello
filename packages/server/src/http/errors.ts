import { HTTPException } from "hono/http-exception";

/** Stop a route with a JSON error body; the app error handler returns it as-is. */
export function reject(status: 400 | 403 | 404 | 409, error: string, message: string): never {
	throw new HTTPException(status, { res: Response.json({ error, message }, { status }) });
}
