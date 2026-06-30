import { TanStackDevtools } from "@tanstack/react-devtools";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { createRootRoute, Outlet } from "@tanstack/react-router";
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";
import { AutumnProvider } from "autumn-js/react";
import { Toaster } from "#/components/ui/sonner";
import { SERVER } from "@/components/agents/types";
import { ThemeProvider } from "@/components/ui/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";

const queryClient = new QueryClient({
	defaultOptions: {
		queries: {
			staleTime: 30_000,
			refetchOnWindowFocus: false,
		},
	},
});

export const Route = createRootRoute({
	component: RootComponent,
});

function RootComponent() {
	return (
		<>
			<QueryClientProvider client={queryClient}>
				{/* Billing: talks to Autumn through our Better Auth endpoints (/api/auth/autumn/*).
				    backendUrl routes those to the API host (VITE_SERVER_URL); empty in dev,
				    where Vite proxies /api, so it falls back to the current origin. */}
				<AutumnProvider useBetterAuth backendUrl={SERVER}>
					<ThemeProvider>
						<TooltipProvider>
							<Outlet />
						</TooltipProvider>
						<Toaster />
					</ThemeProvider>
				</AutumnProvider>

				<TanStackDevtools
					config={{
						position: "bottom-right",
					}}
					plugins={[
						{
							name: "TanStack Router",
							render: <TanStackRouterDevtoolsPanel />,
						},
					]}
				/>
				<ReactQueryDevtools initialIsOpen={false} />
			</QueryClientProvider>
		</>
	);
}
