import {
	Body,
	Button,
	Container,
	Head,
	Heading,
	Hr,
	Html,
	Img,
	Link,
	Preview,
	pixelBasedPreset,
	Section,
	Tailwind,
	Text,
} from "@react-email/components";

interface VerificationEmailProps {
	email: string;
	verificationUrl: string;
	appName?: string;
	logoUrl?: string;
}

export function VerificationEmail({ email, verificationUrl, appName = "Yello", logoUrl }: VerificationEmailProps) {
	const previewText = `Verify your email for ${appName}`;

	return (
		<Html>
			<Head />
			<Tailwind
				config={{
					presets: [pixelBasedPreset],
				}}
			>
				<Body className="mx-auto my-auto bg-white px-2 font-sans">
					<Preview>{previewText}</Preview>
					<Container className="mx-auto my-[40px] max-w-[465px] rounded border border-solid border-[#eaeaea] p-[20px]">
						{logoUrl ? (
							<Section className="mt-[20px]">
								<Img alt={`${appName} logo`} className="mx-auto my-0" height="72" src={logoUrl} width="72" />
							</Section>
						) : null}
						<Heading className="mx-0 my-[30px] p-0 text-center font-normal text-[24px] text-black">
							Verify your email for <strong>{appName}</strong>
						</Heading>
						<Text className="text-[14px] leading-[24px] text-black">Hello,</Text>
						<Text className="text-[14px] leading-[24px] text-black">
							Use the button below to confirm <span className="font-semibold">{email}</span>. Opening this link
							verifies your address and signs you in to <strong>{appName}</strong>.
						</Text>
						<Section className="mb-[32px] mt-[32px] text-center">
							<Button
								className="rounded bg-[#000000] px-5 py-3 text-center text-[12px] font-semibold text-white no-underline"
								href={verificationUrl}
							>
								Verify email address
							</Button>
						</Section>
						<Text className="text-[14px] leading-[24px] text-black">
							Or copy and paste this URL into your browser:{" "}
							<Link className="text-blue-600 no-underline" href={verificationUrl}>
								{verificationUrl}
							</Link>
						</Text>
						<Hr className="mx-0 my-[26px] w-full border border-solid border-[#eaeaea]" />
						<Text className="text-[12px] leading-[24px] text-[#666666]">
							This verification email was intended for <span className="text-black">{email}</span>. If you were
							not expecting it, you can ignore this email. If you are concerned about your account&apos;s safety,
							reply to this email to get in touch with us.
						</Text>
					</Container>
				</Body>
			</Tailwind>
		</Html>
	);
}

VerificationEmail.PreviewProps = {
	email: "ada@example.com",
	verificationUrl: "https://double-descent.example.com/api/auth/verify-email",
	appName: "Yello",
	logoUrl: "https://double-descent.example.com/logo192.png",
} satisfies VerificationEmailProps;

export default VerificationEmail;
