import { Journal } from "../journal";

const reserve = Journal.prototype.reserve;
Journal.prototype.reserve = function (...args) {
	const reservation = reserve.apply(this, args);
	if (reservation) process.kill(process.pid, "SIGKILL");
	return reservation;
};
