// Pure date logic for the set API: which published service is "current".
// No Worker or KV types here, so the tests can import it directly.

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The church's wall-clock day. A service stays current through the end of its day in Salem. */
export const SERVICE_TIME_ZONE = "America/Los_Angeles";

/** Today as YYYY-MM-DD in the church's time zone. */
export function serviceToday(now: Date = new Date(), timeZone: string = SERVICE_TIME_ZONE): string {
	const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
	const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
	return `${part("year")}-${part("month")}-${part("day")}`;
}

/**
 * The service the home page shows: the nearest one dated today or later,
 * else the most recent past one. ISO dates sort as text, so no Date math.
 * Publishing an old date can never move this.
 */
export function pickCurrentDate(dates: readonly string[], today: string): string | null {
	const valid = dates.filter((date) => DATE_RE.test(date)).sort();
	if (valid.length === 0) return null;
	return valid.find((date) => date >= today) ?? valid[valid.length - 1];
}
