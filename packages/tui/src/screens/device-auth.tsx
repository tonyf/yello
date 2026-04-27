import { exec } from "node:child_process";
import { platform } from "node:os";
import { TextAttributes } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import type { DeviceCodeResponse } from "@yellobook/core";
import { useEffect, useRef, useState } from "react";
import { useApi } from "../hooks/use-api";
import { useAuth } from "../hooks/use-auth";
import { C } from "../theme";

function openUrl(url: string) {
	const cmd = platform() === "darwin" ? "open" : platform() === "win32" ? "start" : "xdg-open";
	exec(`${cmd} "${url}"`);
}

function formatUserCode(code: string): string {
	if (code.length === 8 && !code.includes("-")) {
		return `${code.slice(0, 4)}-${code.slice(4)}`;
	}
	return code;
}

const CLIENT_ID = "yello-tui";

export function DeviceAuthScreen({ onSuccess }: { onSuccess: () => void }) {
	const api = useApi();
	const { setSession, setOrg } = useAuth();
	const [deviceData, setDeviceData] = useState<DeviceCodeResponse | null>(null);
	const [status, setStatus] = useState<"requesting" | "polling" | "error">("requesting");
	const [errorMsg, setErrorMsg] = useState("");
	const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const pollIntervalRef = useRef(5);

	useEffect(() => {
		let cancelled = false;

		async function requestCode() {
			try {
				const data = await api.requestDeviceCode(CLIENT_ID);
				if (cancelled) return;
				setDeviceData(data);
				setStatus("polling");
				pollIntervalRef.current = data.interval || 5;
				const verifyUrl = data.verification_uri_complete || data.verification_uri;
				openUrl(verifyUrl);
			} catch (err) {
				if (cancelled) return;
				setErrorMsg(err instanceof Error ? err.message : "unknown error");
				setStatus("error");
			}
		}

		requestCode();
		return () => {
			cancelled = true;
		};
	}, [api]);

	useEffect(() => {
		if (status !== "polling" || !deviceData) return;

		let cancelled = false;

		async function poll() {
			if (cancelled || !deviceData) return;

			try {
				const result = await api.pollDeviceToken(deviceData.device_code, CLIENT_ID);
				if (cancelled) return;

				if (result.access_token) {
					api.setToken(result.access_token);
					const session = await api.getSession();
					if (cancelled) return;
					if (session) {
						setSession(session);
						const orgs = await api.listOrganizations();
						if (cancelled) return;
						const firstOrg = orgs[0];
						if (firstOrg) setOrg(firstOrg);
						onSuccess();
					} else {
						setErrorMsg("Authorized but failed to load session");
						setStatus("error");
					}
					return;
				}

				if (result.error) {
					switch (result.error) {
						case "authorization_pending":
							break;
						case "slow_down":
							pollIntervalRef.current += 5;
							break;
						case "access_denied":
							if (!cancelled) {
								setErrorMsg("Access denied by user. Please try again.");
								setStatus("error");
							}
							return;
						case "expired_token":
							if (!cancelled) {
								setErrorMsg("Device code expired. Please try again.");
								setStatus("error");
							}
							return;
						default:
							if (!cancelled) {
								setErrorMsg(result.error_description ?? result.error);
								setStatus("error");
							}
							return;
					}
				}
			} catch {
				// Network error -- retry
			}

			if (!cancelled) {
				pollTimerRef.current = setTimeout(poll, pollIntervalRef.current * 1000);
			}
		}

		pollTimerRef.current = setTimeout(poll, pollIntervalRef.current * 1000);

		return () => {
			cancelled = true;
			if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
		};
	}, [status, deviceData, api, onSuccess, setSession, setOrg]);

	useKeyboard((key) => {
		if (key.name === "r" && deviceData) {
			const verifyUrl = deviceData.verification_uri_complete || deviceData.verification_uri;
			openUrl(verifyUrl);
		}
	});

	if (status === "error") {
		return (
			<box alignItems="center" justifyContent="center" flexGrow={1} flexDirection="column" gap={1}>
				<ascii-font font="tiny" text="Yello" />
				<box
					borderStyle="rounded"
					borderColor={C.error}
					padding={1}
					width={52}
					gap={1}
					flexDirection="column"
					title=" Error "
				>
					<text fg={C.error}>{errorMsg}</text>
				</box>
			</box>
		);
	}

	if (!deviceData) {
		return (
			<box alignItems="center" justifyContent="center" flexGrow={1} flexDirection="column" gap={1}>
				<ascii-font font="tiny" text="Yello" />
				<box
					borderStyle="rounded"
					borderColor={C.border}
					padding={1}
					width={52}
					gap={1}
					flexDirection="column"
					title=" Sign In "
				>
					<text fg={C.muted} attributes={TextAttributes.DIM}>
						Requesting device code...
					</text>
				</box>
			</box>
		);
	}

	const userCode = formatUserCode(deviceData.user_code);

	return (
		<box alignItems="center" justifyContent="center" flexGrow={1} flexDirection="column" gap={1}>
			<ascii-font font="tiny" text="Yello" />
			<box
				borderStyle="rounded"
				borderColor={C.accent}
				padding={1}
				width={52}
				gap={1}
				flexDirection="column"
				title=" Sign In "
			>
				<text fg={C.text}>A browser window has been opened.</text>
				<text fg={C.muted}>Enter this code to authorize:</text>
				<text> </text>
				<box
					backgroundColor={C.surface}
					paddingTop={1}
					paddingBottom={1}
					paddingLeft={4}
					paddingRight={4}
					alignItems="center"
				>
					<text>
						<b fg={C.brand}>{userCode}</b>
					</text>
				</box>
				<text> </text>
				<text fg={C.dim} attributes={TextAttributes.DIM}>
					{deviceData.verification_uri}
				</text>
				<text> </text>
				<text fg={C.muted}>
					Waiting for authorization... <span fg={C.dim}>r = re-open browser</span>
				</text>
			</box>
		</box>
	);
}
