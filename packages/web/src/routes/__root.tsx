import { usernamePlugin } from "@better-auth-ui/core/plugins/username";
import { TanStackDevtools } from "@tanstack/react-devtools";
import { QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { createRootRoute, HeadContent, Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";
import { AutumnProvider } from "autumn-js/react";
import type { ReactNode } from "react";
import { z } from "zod";
import { Toaster } from "#/components/ui/sonner";
import { SERVER } from "@/components/agents/types";
import { AnalyticsProvider } from "@/components/analytics-provider";
import { AuthProvider } from "@/components/auth/auth-provider";
import { NotFoundPage } from "@/components/not-found";
import { PrivacyProgress } from "@/components/privacy-progress";
import { ThemeProvider, useTheme } from "@/components/ui/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { authClient } from "@/lib/auth-client";
import { deleteUserPlugin } from "@/lib/auth/delete-user-plugin";
import { themePlugin } from "@/lib/auth/theme-plugin";
import { queryClient } from "@/lib/query-client";

export const Route = createRootRoute({
	component: RootComponent,
	notFoundComponent: NotFoundPage,
});

function RootComponent() {
	const pathname = useRouterState({ select: (state) => state.location.pathname });

	const isMarketingPage =
		pathname === "/" || pathname === "/about" || pathname === "/legal/terms" || pathname === "/legal/privacy";

	return (
		<QueryClientProvider client={queryClient}>
			<HeadContent />
			{/* Billing: talks to Autumn through our Better Auth endpoints (/api/auth/autumn/*).
				    backendUrl routes those to the API host (VITE_SERVER_URL); empty in dev,
				    where Vite proxies /api, so it falls back to the current origin. */}
			<AutumnProvider useBetterAuth backendUrl={SERVER}>
				<ThemeProvider>
					<YelloAuthProvider>
						<AnalyticsProvider>
							<TooltipProvider>
								<div className="contents" data-app-theme={isMarketingPage ? undefined : "workspace"}>
									<Outlet />
									<PrivacyProgress />
								</div>
							</TooltipProvider>
						</AnalyticsProvider>
					</YelloAuthProvider>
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
	);
}

function YelloAuthProvider({ children }: { children: ReactNode }) {
	const navigate = useNavigate();
	const { theme, setTheme } = useTheme();

	return (
		<AuthProvider
			authClient={authClient}
			queryClient={queryClient}
			additionalFields={[
				{
					name: "username",
					type: "string",
					label: "Username",
					required: true,
					profile: true,
					signUp: false,
				},
				{
					name: "bio",
					type: "string",
					inputType: "textarea",
					label: "Public bio",
					placeholder: "Help your connections understand who you are and what you work on.",
					profile: true,
					signUp: false,
					validate: (value) => {
						if ((z.string().optional().catch(undefined).parse(value)?.trim().length ?? 0) > 500) {
							throw new Error("Public bio must be 500 characters or fewer.");
						}
					},
				},
			]}
			basePaths={{
				auth: "/auth",
				settings: "/dashboard/settings",
				organization: "/dashboard/settings/organizations",
			}}
			redirectTo="/dashboard"
			emailAndPassword={{
				enabled: true,
				confirmPassword: true,
				forgotPassword: true,
				minPasswordLength: 8,
				name: false,
				requireEmailVerification: true,
			}}
			plugins={[
				usernamePlugin({
					isUsernameAvailable: true,
					maxUsernameLength: 32,
					minUsernameLength: 3,
				}),
				themePlugin({
					theme,
					setTheme: (nextTheme) => setTheme(z.enum(["dark", "light", "system"]).parse(nextTheme)),
				}),
				deleteUserPlugin({ sendDeleteAccountVerification: true }),
			]}
			navigate={({ to, replace }) => void navigate({ to, replace })}
			Link={({ href, ...props }) => <Link to={href} {...props} />}
		>
			{children}
		</AuthProvider>
	);
}
