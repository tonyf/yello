export type DeviceAuthOptions = {
	request: {
		userCode: string;
		clientId: string | null;
		scope: string | null;
		expiresAt: string;
	};
	user: {
		id: string;
		name: string;
		email: string;
	};
};
