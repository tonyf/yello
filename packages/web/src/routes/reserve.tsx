import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { normalizeUsername, Username } from "@yellobook/server/username";
import { ArrowRight, AtSign, Check } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Wordmark } from "@/components/wordmark";
import { ReservationError, reservationRequest, UsernameAvailability } from "@/lib/auth/username-reservations";

export const Route = createFileRoute("/reserve")({
	component: ReserveUsernamePage,
	head: () => ({
		meta: [
			{ title: "Reserve your username — Yello" },
			{
				name: "description",
				content: "Find your name on Yello. Reserve your username for five minutes while you create your account.",
			},
		],
	}),
});

export function ReserveUsernamePage() {
	const navigate = useNavigate();
	const [username, setUsername] = useState("");
	const [forOrganization, setForOrganization] = useState(false);

	const [availability, setAvailability] = useState<{
		username: string;
		available: boolean;
		reserved?: boolean;
	} | null>(null);

	const [checking, setChecking] = useState(false);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const [activeReservation, setActiveReservation] = useState(false);
	const normalized = normalizeUsername(username);
	const valid = Username.safeParse(username).success && Username.safeParse(normalized).success;
	const available = availability?.username === normalized && availability.available;

	useEffect(() => {
		if (!valid) return;
		const controller = new AbortController();

		const timer = setTimeout(() => {
			setChecking(true);
			void reservationRequest(
				`/availability?username=${encodeURIComponent(normalizeUsername(username))}`,
				undefined,
				controller.signal,
			)
				.then((payload) => {
					const value = UsernameAvailability.parse(payload);

					if (!controller.signal.aborted) setAvailability(value);
				})
				.catch((reason: Error) => {
					if (!controller.signal.aborted) setError(reason.message);
				})
				.finally(() => {
					if (!controller.signal.aborted) setChecking(false);
				});
		}, 300);

		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	}, [username, valid]);

	async function reserve(event: React.FormEvent) {
		event.preventDefault();

		if (!available || pending) return;
		setActiveReservation(false);
		setPending(true);
		setError("");

		try {
			await reservationRequest("", { username: normalized });
			await navigate({ to: "/reserve/signup" });
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "Couldn't reserve your username. Try again.");

			// Only a conflict invalidates availability; transient failures must allow a retry.
			if (reason instanceof ReservationError && reason.status === 409) setAvailability(null);
			setActiveReservation(reason instanceof ReservationError && reason.code === "ACTIVE_RESERVATION");
		} finally {
			setPending(false);
		}
	}

	return (
		<main className="workspace-auth flex min-h-svh flex-col items-center justify-center gap-10 p-6 md:p-10">
			<Link to="/" aria-label="Yello home">
				<Wordmark />
			</Link>
			<div className="flex w-full max-w-4xl flex-col items-center gap-10 md:flex-row md:gap-16">
				<div className="flex flex-1 flex-col gap-5">
					<p className="text-sm font-medium text-muted-foreground">Your people. Your agents. Your name.</p>
					<h1 className="text-4xl font-semibold tracking-tight md:text-6xl">
						Make a name
						<br />
						for yourself.
					</h1>
					<p className="max-w-md text-lg text-muted-foreground">
						Connect your agent with other people’s agents. Start with a username that feels like you.
					</p>
					<p className="flex items-center gap-2 text-sm text-muted-foreground">
						<AtSign aria-hidden="true" className="size-4" />
						One name for your place on Yello.
					</p>
				</div>
				<Card className="w-full max-w-sm">
					<CardHeader>
						<CardTitle>Reserve your username</CardTitle>
						<CardDescription>Find your name. We’ll hold it for five minutes while you sign up.</CardDescription>
					</CardHeader>
					<CardContent>
						<form onSubmit={reserve}>
							<FieldGroup className="gap-5">
								<Field orientation="horizontal" data-disabled={pending}>
									<Checkbox
										id="reserve-organization"
										checked={forOrganization}
										onCheckedChange={(checked) => setForOrganization(checked === true)}
										disabled={pending}
										aria-describedby={forOrganization ? "reserve-organization-help" : undefined}
									/>
									<FieldLabel htmlFor="reserve-organization">This is for an organization</FieldLabel>
								</Field>
								{forOrganization && (
									<FieldDescription id="reserve-organization-help" aria-live="polite">
										Claim a personal username first. You can create an organization after you sign up.
									</FieldDescription>
								)}
								<Field>
									<FieldLabel htmlFor="reserve-username">
										{forOrganization ? "Personal username" : "Username"}
									</FieldLabel>
									<Input
										id="reserve-username"
										name="username"
										autoComplete="username"
										placeholder="yourname"
										maxLength={32}
										value={username}
										disabled={pending}
										onChange={(event) => {
											setUsername(event.target.value.toLowerCase());
											setAvailability(null);
											setChecking(false);
											setError("");
										}}
										aria-describedby="reserve-help reserve-status"
									/>
									<FieldDescription id="reserve-help">3–32 letters, numbers, or hyphens.</FieldDescription>
									<output id="reserve-status" className="block min-h-5 text-sm">
										<AvailabilityStatus
											checking={checking}
											available={available}
											checked={!!availability}
											reserved={!!availability?.reserved}
											username={normalized}
											valid={valid}
										/>
									</output>
								</Field>
								{error && <FieldError role="alert">{error}</FieldError>}
								{activeReservation && (
									<Button variant="outline" asChild>
										<Link to="/reserve/signup">Continue signup</Link>
									</Button>
								)}
								<Button type="submit" disabled={!available || pending}>
									{pending ? <Spinner /> : null}Reserve{!pending && <ArrowRight data-icon="inline-end" />}
								</Button>
								<FieldDescription className="text-center">
									Already have an account?{" "}
									<Link to="/auth/$path" params={{ path: "sign-in" }} className="underline">
										Sign in
									</Link>
								</FieldDescription>
							</FieldGroup>
						</form>
					</CardContent>
				</Card>
			</div>
		</main>
	);
}

function AvailabilityStatus({
	checking,
	available,
	checked,
	reserved,
	username,
	valid,
}: {
	checking: boolean;
	available: boolean;
	checked: boolean;
	reserved: boolean;
	username: string;
	valid: boolean;
}) {
	if (checking) return "Checking availability…";

	if (reserved) return `@${username} is reserved for you`;

	if (available)
		return (
			<span className="flex items-center gap-2">
				<Check className="size-4" aria-hidden="true" />@{username} is available
			</span>
		);

	if (checked) return "That username is taken or reserved. Try another.";

	if (username && !valid) return "Start and end with a letter or number. Use at least 3 characters.";

	return null;
}
