import { HTTPException } from "hono/http-exception";

/** Stop route execution with a structured JSON error response. */
export function reject(status: 400 | 401 | 403 | 404 | 409, error: string, message: string): never {
	throw new HTTPException(status, { res: Response.json({ error, message }, { status }) });
}
