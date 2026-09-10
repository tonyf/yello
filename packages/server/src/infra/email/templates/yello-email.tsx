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
	Section,
	Text,
} from "@react-email/components";
import type { CSSProperties, ReactNode } from "react";
import { wordmarkImages } from "../wordmark-images";

// Email clients need literal, inline styles; keep the shared product palette here.
// React Email moves Body styles into a wrapper cell, which the media queries also target.
export const emailTheme = {
	background: "#faf9f6",
	card: "#fffefb",
	foreground: "#24221e",
	muted: "#696358",
	border: "#ebeae6",
	primary: "#f5e000",
	font: '-apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif',
};

const paragraph: CSSProperties = {
	color: emailTheme.foreground,
	fontSize: "15px",
	lineHeight: "24px",
	margin: "0 0 16px",
	overflowWrap: "anywhere",
};

export function EmailText({ children }: { children: ReactNode }) {
	return (
		<Text className="email-text" style={paragraph}>
			{children}
		</Text>
	);
}

export function EmailDetail({ children }: { children: ReactNode }) {
	return (
		<Text
			className="email-muted"
			style={{ ...paragraph, color: emailTheme.muted, fontSize: "13px", lineHeight: "21px" }}
		>
			{children}
		</Text>
	);
}

export function YelloEmail({
	title,
	preview,
	children,
	action,
	notice,
}: {
	title: string;
	preview: string;
	children: ReactNode;
	action?: { label: string; url: string };
	notice?: string;
}) {
	return (
		<Html lang="en">
			<Head>
				<meta name="color-scheme" content="light dark" />
				<meta name="supported-color-schemes" content="light dark" />
				<style>{`
@media only screen and (max-width: 480px) {
 .email-body > table > tbody > tr > td { padding: 24px 12px !important; }
 .email-card { padding: 24px !important; }
 .email-heading { font-size: 22px !important; line-height: 29px !important; }
}
@media (prefers-color-scheme: dark) {
 .email-body, .email-body > table > tbody > tr > td { background-color: #151412 !important; }
 .email-card { background-color: #1d1c19 !important; border-color: #36332c !important; box-shadow: none !important; }
 .email-wordmark-light { display: none !important; }
 .email-wordmark-dark { display: block !important; }
 .email-wordmark, .email-heading, .email-text, .email-link { color: #f0eee8 !important; }
 .email-muted { color: #aaa497 !important; }
 .email-rule { border-color: #36332c !important; }
 .email-button { background-color: #f5e000 !important; color: #24221e !important; }
}`}</style>
			</Head>
			<Preview>{preview}</Preview>
			<Body
				className="email-body"
				style={{
					margin: 0,
					padding: "40px 16px",
					backgroundColor: emailTheme.background,
					fontFamily: emailTheme.font,
				}}
			>
				<Container style={{ width: "100%", maxWidth: "520px", margin: "0 auto" }}>
					<Section style={{ padding: "0 0 28px", textAlign: "center" }}>
						<Link
							href="https://yello.sh"
							className="email-wordmark"
							aria-label="Yello"
							style={{
								color: emailTheme.foreground,
								fontSize: "32px",
								fontWeight: 800,
								letterSpacing: "-2px",
								lineHeight: "38px",
								textDecoration: "none",
							}}
						>
							{wordmarkImages.map((image) => (
								<Img
									key={image.theme}
									src={`cid:${image.contentId}`}
									alt="Yello"
									width={image.width}
									height={image.height}
									className={`email-wordmark-${image.theme}`}
									style={{
										display: image.theme === "light" ? "block" : "none",
										margin: "0 auto",
										border: 0,
										...outlookWordmarkStyle(image.theme),
									}}
								/>
							))}
						</Link>
					</Section>
					<Section
						className="email-card"
						style={{
							padding: "32px",
							backgroundColor: emailTheme.card,
							border: `1px solid ${emailTheme.border}`,
							boxShadow: "0 2px 4px rgba(36, 34, 30, 0.04), 0 12px 32px rgba(36, 34, 30, 0.06)",
							borderRadius: "20px",
						}}
					>
						<Heading
							as="h1"
							className="email-heading"
							style={{
								margin: "0 0 20px",
								color: emailTheme.foreground,
								fontSize: "24px",
								fontWeight: 600,
								letterSpacing: "-0.6px",
								lineHeight: "32px",
							}}
						>
							{title}
						</Heading>
						{children}
						{action && (
							<>
								<Section style={{ padding: "8px 0 24px" }}>
									<Button
										className="email-button"
										href={action.url}
										style={{
											backgroundColor: emailTheme.primary,
											color: emailTheme.foreground,
											borderRadius: "999px",
											fontWeight: 600,
											fontSize: "14px",
											lineHeight: "20px",
											padding: "13px 24px",
											textDecoration: "none",
											textAlign: "center",
										}}
									>
										{action.label}
									</Button>
								</Section>
								<Hr
									className="email-rule"
									style={{ border: 0, borderTop: `1px solid ${emailTheme.border}`, margin: "0 0 20px" }}
								/>
								<Text
									className="email-muted"
									style={{ margin: "0 0 8px", color: emailTheme.muted, fontSize: "12px", lineHeight: "19px" }}
								>
									If the button doesn't work, copy this link into your browser:
								</Text>
								<Link
									className="email-link"
									href={action.url}
									style={{
										color: emailTheme.foreground,
										fontSize: "12px",
										lineHeight: "19px",
										textDecoration: "underline",
										wordBreak: "break-all",
										overflowWrap: "anywhere",
									}}
								>
									{action.url}
								</Link>
							</>
						)}
					</Section>
					<Section style={{ padding: "20px 12px 0" }}>
						{notice && (
							<Text
								className="email-muted"
								style={{ margin: "0 0 12px", fontSize: "12px", lineHeight: "19px", color: emailTheme.muted }}
							>
								{notice}
							</Text>
						)}
						<Text
							className="email-muted"
							style={{ margin: 0, fontSize: "12px", lineHeight: "19px", color: emailTheme.muted }}
						>
							Sent by Yello · Your people. Your agents.
						</Text>
					</Section>
				</Container>
			</Body>
		</Html>
	);
}

type OutlookStyle = { msoHide?: string };

function outlookWordmarkStyle(theme: string): OutlookStyle {
	const style: OutlookStyle = {};

	if (theme === "dark") style.msoHide = "all";

	return style;
}
