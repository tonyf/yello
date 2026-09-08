import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { CLISetup } from "@/components/auth/cli-setup";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { Wordmark } from "@/components/wordmark";
import { generateUsername, usernameFromName } from "@/lib/auth/generate-username";
import { needsProfile, profileDestination, profileNextURL } from "@/lib/auth/profile-onboarding";
import { authClient, invalidateSessionQuery } from "@/lib/auth-client";

export const Route = createFileRoute("/onboarding")({
	validateSearch: (search: Record<string, unknown>) => ({
		redirectTo: typeof search.redirectTo === "string" ? search.redirectTo : undefined,
		step: search.step === "cli" ? ("cli" as const) : undefined,
	}),
	beforeLoad: async ({ search, location }) => {
		const session = await authClient.getSession();
		if (!session.data) {
			throw redirect({ href: `/auth/redirect?redirectTo=${encodeURIComponent(location.href)}` });
		}
		const destination = profileDestination(search.redirectTo, window.location.origin);
		if (!needsProfile(session.data.user) && search.step !== "cli") throw redirect({ href: destination });
		return { user: session.data.user, destination };
	},
	component: OnboardingPage,
});

function OnboardingPage() {
	const { user, destination } = Route.useRouteContext();
	const { step } = Route.useSearch();
	if (step === "cli" && !needsProfile(user)) {
		return (
			<main className="workspace-auth flex min-h-svh w-full items-center justify-center p-6 md:p-10">
				<Link className="workspace-brand" to="/" aria-label="Yello home">
					<Wordmark />
				</Link>
				<CLISetup destination={destination} />
			</main>
		);
	}
	return <ProfileOnboarding user={user} destination={destination} />;
}

export function ProfileOnboarding({
	user,
	destination,
}: {
	user: { name?: string | null; username?: string | null };
	destination: string;
}) {
	const focusName = useCallback((input: HTMLInputElement | null) => input?.focus(), []);
	const [name, setName] = useState(user.name ?? "");
	const [customUsername, setCustomUsername] = useState<string | null>(user.username || null);
	const [usernameSuffix, setUsernameSuffix] = useState("");
	const usernameStem = usernameFromName(name).slice(0, usernameSuffix ? 30 : 32);
	const username = customUsername ?? (usernameStem ? `${usernameStem}${usernameSuffix}` : "");
	const [pending, setPending] = useState(false);
	const submitting = useRef(false);
	const [error, setError] = useState("");

	async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (submitting.current) return;
		const displayName = name.trim();
		const handle = username.trim().toLowerCase();
		if (!displayName) {
			setError("Enter your name.");
			return;
		}
		if (!/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(handle)) {
			setError("Use 3–32 letters, numbers, or hyphens. Start and end with a letter or number.");
			return;
		}
		submitting.current = true;
		setPending(true);
		setError("");
		try {
			const result = await authClient.updateUser({ name: displayName, username: handle });
			if (result.error) {
				setError(result.error.message ?? "Couldn't save your profile. Please try again.");
				return;
			}
			await invalidateSessionQuery();
			// Keep the CLI step in the URL so it survives refreshes.
			window.location.replace(profileNextURL(destination, window.location.origin));
		} catch {
			setError("Couldn't save your profile. Please try again.");
		} finally {
			submitting.current = false;
			setPending(false);
		}
	}

	return (
		<main className="workspace-auth flex min-h-svh w-full items-center justify-center p-6 md:p-10">
			<Link className="workspace-brand" to="/" aria-label="Yello home">
				<Wordmark />
			</Link>
			<Card className="w-full max-w-sm">
				<CardHeader>
					<CardTitle className="text-xl font-semibold">Make yourself at home</CardTitle>
					<CardDescription>Choose your name and username to get started.</CardDescription>
				</CardHeader>
				<CardContent>
					<form onSubmit={handleSubmit}>
						<FieldGroup>
							<Field>
								<FieldLabel htmlFor="profile-name">Name</FieldLabel>
								<Input
									id="profile-name"
									placeholder="Your name"
									name="name"
									autoComplete="name"
									ref={focusName}
									required
									value={name}
									disabled={pending}
									onChange={(event) => {
										setName(event.target.value);
										setError("");
									}}
								/>
							</Field>
							<Field>
								<FieldLabel htmlFor="profile-username">Username</FieldLabel>
								<InputGroup>
									<InputGroupInput
										id="profile-username"
										placeholder="Choose a username"
										name="username"
										autoComplete="username"
										required
										minLength={3}
										maxLength={32}
										value={username}
										disabled={pending}
										onChange={(event) => {
											setCustomUsername(event.target.value.toLowerCase());
											setError("");
										}}
										aria-describedby="username-description"
									/>
									<InputGroupAddon align="inline-end">
										<InputGroupButton
											size="icon-xs"
											aria-label="Generate another username"
											title="Generate another username"
											disabled={pending || !usernameStem}
											onClick={() => {
												setUsernameSuffix(generateUsername(name, username).slice(-2));
												setCustomUsername(null);
												setError("");
											}}
										>
											<RefreshCw />
										</InputGroupButton>
									</InputGroupAddon>
								</InputGroup>
								<FieldDescription id="username-description">
									Use letters, numbers, or hyphens. This is your public handle.
								</FieldDescription>
							</Field>
							{error && <FieldError role="alert">{error}</FieldError>}
							<Button type="submit" disabled={pending}>
								{pending && <Spinner />}Continue
							</Button>
						</FieldGroup>
					</form>
				</CardContent>
			</Card>
		</main>
	);
}
