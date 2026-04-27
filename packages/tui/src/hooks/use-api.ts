import type { createApiClient } from "@yellobook/core";
import { createContext, useContext } from "react";

export type ApiClient = ReturnType<typeof createApiClient>;

const ApiContext = createContext<ApiClient | null>(null);

export const ApiProvider = ApiContext.Provider;

export function useApi(): ApiClient {
	const api = useContext(ApiContext);
	if (!api) throw new Error("useApi must be used within an ApiProvider");
	return api;
}
