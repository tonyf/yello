import type { AuthType } from "@server/features/auth";
import type { RequestIdVariables } from "hono/request-id";
import type { SecureHeadersVariables } from "hono/secure-headers";

export type AppEnv = {
	Variables: AuthType & RequestIdVariables & SecureHeadersVariables;
};
