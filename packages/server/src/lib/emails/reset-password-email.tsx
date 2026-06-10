import {
	Body,
	Button,
	Container,
	Head,
	Heading,
	Hr,
	Html,
	Link,
	Preview,
	pixelBasedPreset,
	Section,
	Tailwind,
	Text,
} from "@react-email/components";

interface ResetPasswordEmailProps {
	email: string;
	resetUrl: string;
	appName?: string;
}

export function ResetPasswordEmail({ email, resetUrl, appName = "Yello" }: ResetPasswordEmailProps) {
	const previewText = `Reset your ${appName} password`;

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
						<Heading className="mx-0 my-[30px] p-0 text-center font-normal text-[24px] text-black">
							Reset your <strong>{appName}</strong> password
						</Heading>
						<Text className="text-[14px] leading-[24px] text-black">Hello,</Text>
						<Text className="text-[14px] leading-[24px] text-black">
							We received a request to reset the password for{" "}
							<span className="font-semibold">{email}</span>. Use the button below to choose a new one.
						</Text>
						<Section className="mb-[32px] mt-[32px] text-center">
							<Button
								className="rounded bg-[#000000] px-5 py-3 text-center text-[12px] font-semibold text-white no-underline"
								href={resetUrl}
							>
								Reset password
							</Button>
						</Section>
						<Text className="text-[14px] leading-[24px] text-black">
							Or copy and paste this URL into your browser:{" "}
							<Link className="text-blue-600 no-underline" href={resetUrl}>
								{resetUrl}
							</Link>
						</Text>
						<Hr className="mx-0 my-[26px] w-full border border-solid border-[#eaeaea]" />
						<Text className="text-[#666666] text-[12px] leading-[24px]">
							If you didn't request a password reset, you can safely ignore this email — your password will not
							change.
						</Text>
					</Container>
				</Body>
			</Tailwind>
		</Html>
	);
}
