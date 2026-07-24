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

interface SignupInviteEmailProps {
	email: string;
	inviterName: string;
	inviteUrl: string;
	appName?: string;
}

export function SignupInviteEmail({ email, inviterName, inviteUrl, appName = "Yello" }: SignupInviteEmailProps) {
	const previewText = `${inviterName} invited you to join ${appName}`;

	return (
		<Html>
			<Head />
			<Tailwind config={{ presets: [pixelBasedPreset] }}>
				<Body className="mx-auto my-auto bg-white px-2 font-sans">
					<Preview>{previewText}</Preview>
					<Container className="mx-auto my-[40px] max-w-[465px] rounded border border-solid border-[#eaeaea] p-[20px]">
						<Heading className="mx-0 my-[30px] p-0 text-center font-normal text-[24px] text-black">
							You&apos;re invited to <strong>{appName}</strong>
						</Heading>
						<Text className="text-[14px] leading-[24px] text-black">Hello,</Text>
						<Text className="text-[14px] leading-[24px] text-black">
							{inviterName} invited <span className="font-semibold">{email}</span> to create a Yello account.
						</Text>
						<Section className="mb-[32px] mt-[32px] text-center">
							<Button
								className="rounded bg-[#000000] px-5 py-3 text-center text-[12px] font-semibold text-white no-underline"
								href={inviteUrl}
							>
								Create your account
							</Button>
						</Section>
						<Text className="text-[14px] leading-[24px] text-black">
							Or copy and paste this URL into your browser:{" "}
							<Link className="text-blue-600 no-underline" href={inviteUrl}>
								{inviteUrl}
							</Link>
						</Text>
						<Hr className="mx-0 my-[26px] w-full border border-solid border-[#eaeaea]" />
						<Text className="text-[12px] leading-[24px] text-[#666666]">
							This invitation was intended for <span className="text-black">{email}</span>. If you were not
							expecting it, you can ignore this email.
						</Text>
					</Container>
				</Body>
			</Tailwind>
		</Html>
	);
}

SignupInviteEmail.PreviewProps = {
	email: "ada@example.com",
	inviterName: "Grace Hopper",
	inviteUrl: "https://yello.example.com/sign-up?invite=token",
	appName: "Yello",
} satisfies SignupInviteEmailProps;

export default SignupInviteEmail;
