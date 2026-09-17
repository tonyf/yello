import { useQuery } from "@tanstack/react-query";
import { api, ApiError, parseApiResponse } from "./api-client";

export async function loadSetupStatus(signal?: AbortSignal) {
	return parseApiResponse(api.setup.$get({}, { init: { signal } }));
}

export type SetupStatus = Awaited<ReturnType<typeof loadSetupStatus>>;

export const setupQueryKey = (viewerId: string | undefined) => ["setup", viewerId];

export function isSetupComplete(status: SetupStatus) {
	return status.cliLoggedIn && status.hasAgent && status.hasPublicAgent && status.hasConnection;
}

function retryableSetupError(error: Error | null) {
	return !(error instanceof ApiError) || error.status >= 500 || error.status === 429;
}

export function useSetupStatus(viewerId: string | undefined) {
	return useQuery({
		queryKey: setupQueryKey(viewerId),
		queryFn: ({ signal }) => loadSetupStatus(signal),
		enabled: !!viewerId,
		staleTime: 0,
		refetchOnWindowFocus: true,
		retry: (failures, error) => failures < 1 && retryableSetupError(error),
		refetchInterval: (query) => {
			if (!retryableSetupError(query.state.error) || (query.state.data && isSetupComplete(query.state.data)))
				return false;

			return 5_000;
		},
	});
}
