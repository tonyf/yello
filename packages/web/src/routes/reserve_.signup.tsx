import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { PasswordStrengthMeter } from "@/components/auth/password-strength-meter";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Wordmark } from "@/components/wordmark";
import { ReservationError, reservationRequest, UsernameReservation } from "@/lib/auth/username-reservations";

export const Route = createFileRoute("/reserve_/signup")({
	component: ReservedSignupPage,
	head: () => ({ meta: [{ title: "Claim your username — Yello" }, { name: "robots", content: "noindex" }] }),
});

export function ReservedSignupPage() {
	const focusName = useCallback((input: HTMLInputElement | null) => input?.focus(), []);
	const [reservation, setReservation] = useState<(UsernameReservation & { deadline: number }) | null>(null);
	const [loading, setLoading] = useState(true);
	const [now, setNow] = useState(performance.now());
	const [name, setName] = useState("");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [confirmation, setConfirmation] = useState("");
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);
	const [complete, setComplete] = useState(false);
	const [retry, setRetry] = useState(0);

	// oxlint-disable-next-line react/exhaustive-deps -- Retry explicitly reloads the reservation from the server.
	useEffect(() => {
		const controller = new AbortController();
		setLoading(true);
		void reservationRequest("/current", undefined, controller.signal)
			.then((payload) => {
				const value = UsernameReservation.parse(payload);
				setReservation({ ...value, deadline: performance.now() + value.remainingMs });
				setNow(performance.now());
				setError("");
			})
			.catch((reason: Error) => {
				if (!controller.signal.aborted) setError(reason.message);
			})
			.finally(() => {
				if (!controller.signal.aborted) setLoading(false);
			});

		return () => controller.abort();
	}, [retry]);
	useEffect(() => {
		const timer = setInterval(() => setNow(performance.now()), 1000);

		return () => clearInterval(timer);
	}, []);
	const seconds = reservation ? Math.max(0, Math.ceil((reservation.deadline - now) / 1000)) : 0;
	const expired = !!reservation && seconds === 0;

	async function submit(event: React.FormEvent) {
		event.preventDefault();

		if (pending || expired || !reservation) return;

		if (password !== confirmation) {
			setError("Passwords don’t match.");

			return;
		}

		setPending(true);
		setError("");

		try {
			await reservationRequest("/signup", { name: name.trim(), email, password });
			setPassword("");
			setConfirmation("");
			setComplete(true);
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "Couldn't create your account. Try again.");

			if (reason instanceof ReservationError && reason.status === 410)
				setReservation({ ...reservation, deadline: 0 });
		} finally {
			setPending(false);
		}
	}

	async function reserveAgain() {
		if (pending || !reservation) return;
		setPending(true);
		setError("");

		try {
			const value = UsernameReservation.parse(await reservationRequest("", { username: reservation.username }));
			setReservation({ ...value, deadline: performance.now() + value.remainingMs });
			setNow(performance.now());
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "Couldn't reserve your username. Try another.");
		} finally {
			setPending(false);
		}
	}

	if (complete)
		return (
			<SignupShell
				title="Check your email"
				description={`We’ve sent an email to ${email} with your next step. Follow the link to continue.`}
			>
				<div className="flex flex-col gap-4">
					<Link to="/auth/$path" params={{ path: "sign-in" }} className="underline">
						Continue to sign in
					</Link>
				</div>
			</SignupShell>
		);

	if (loading)
		return (
			<SignupShell title="Make it yours" description="Loading your reservation…">
				<Spinner />
			</SignupShell>
		);

	if (!reservation)
		return (
			<SignupShell title="Make it yours" description="Your username is the start of something.">
				<div className="flex flex-col gap-4">
					<FieldError role="alert">{error}</FieldError>
					<Button variant="outline" onClick={() => setRetry(retry + 1)}>
						Try again
					</Button>
					<Link to="/reserve" className="underline">
						Reserve a username
					</Link>
				</div>
			</SignupShell>
		);

	return (
		<SignupShell title="Make it yours" description={`Create your account to claim @${reservation.username}.`}>
			<form onSubmit={submit}>
				<ReservedSignupFields
					expired={expired}
					seconds={seconds}
					focusName={focusName}
					name={name}
					setName={setName}
					pending={pending}
					email={email}
					setEmail={setEmail}
					password={password}
					setPassword={setPassword}
					confirmation={confirmation}
					setConfirmation={setConfirmation}
					error={error}
					reserveAgain={reserveAgain}
				/>
			</form>
		</SignupShell>
	);
}

function ReservedSignupFields({
	expired,
	seconds,
	focusName,
	name,
	setName,
	pending,
	email,
	setEmail,
	password,
	setPassword,
	confirmation,
	setConfirmation,
	error,
	reserveAgain,
}: {
	expired: boolean;
	seconds: number;
	focusName: (input: HTMLInputElement | null) => void | undefined;
	name: string;
	setName: (value: string) => void;
	pending: boolean;
	email: string;
	setEmail: (value: string) => void;
	password: string;
	setPassword: (value: string) => void;
	confirmation: string;
	setConfirmation: (value: string) => void;
	error: string;
	reserveAgain: () => Promise<void>;
}) {
	return (
		<FieldGroup>
			<p className="text-sm text-muted-foreground">
				{expired ? (
					"Your reservation has expired."
				) : (
					<>
						Reserved for{" "}
						<span role="timer" aria-label="Time remaining">
							{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
						</span>
					</>
				)}
			</p>
			<Field>
				<FieldLabel htmlFor="claim-name">Name</FieldLabel>
				<Input
					id="claim-name"
					name="name"
					autoComplete="name"
					ref={focusName}
					required
					maxLength={200}
					value={name}
					onChange={(event) => setName(event.target.value)}
					disabled={pending}
				/>
			</Field>
			<Field>
				<FieldLabel htmlFor="claim-email">Email</FieldLabel>
				<Input
					id="claim-email"
					name="email"
					type="email"
					autoComplete="email"
					required
					value={email}
					onChange={(event) => setEmail(event.target.value)}
					disabled={pending}
				/>
			</Field>
			<Field>
				<FieldLabel htmlFor="claim-password">Password</FieldLabel>
				<Input
					id="claim-password"
					name="password"
					type="password"
					autoComplete="new-password"
					required
					minLength={8}
					maxLength={128}
					value={password}
					onChange={(event) => setPassword(event.target.value)}
					disabled={pending}
				/>
				<PasswordStrengthMeter password={password} />
			</Field>
			<Field>
				<FieldLabel htmlFor="claim-confirmation">Confirm password</FieldLabel>
				<Input
					id="claim-confirmation"
					name="confirmPassword"
					type="password"
					autoComplete="new-password"
					required
					maxLength={128}
					value={confirmation}
					onChange={(event) => setConfirmation(event.target.value)}
					disabled={pending}
				/>
			</Field>
			{error && <FieldError role="alert">{error}</FieldError>}
			<Button type="submit" disabled={pending || expired}>
				{pending && <Spinner />}Create account and claim username
			</Button>
			{expired && (
				<div className="flex flex-col gap-3">
					<Button type="button" variant="outline" disabled={pending} onClick={reserveAgain}>
						Reserve your username again
					</Button>
					<Link to="/reserve" className="text-sm underline">
						Choose another username
					</Link>
				</div>
			)}
		</FieldGroup>
	);
}

function SignupShell({
	title,
	description,
	children,
}: {
	title: string;
	description: string;
	children: React.ReactNode;
}) {
	return (
		<main className="workspace-auth flex min-h-svh flex-col items-center justify-center gap-8 p-6 md:p-10">
			<Link to="/" aria-label="Yello home">
				<Wordmark />
			</Link>
			<Card className="w-full max-w-sm">
				<CardHeader>
					<CardTitle>{title}</CardTitle>
					<CardDescription>{description}</CardDescription>
				</CardHeader>
				<CardContent>{children}</CardContent>
			</Card>
		</main>
	);
}
