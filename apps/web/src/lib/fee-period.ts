/** Short label of a fee period: "2027" for a year, "H1 2027" or "H2 2027" for a half-year. */
export function feePeriodLabel(periodStart: string, periodEnd: string): string {
	const year = periodStart.slice(0, 4);
	const isFullYear = periodStart.slice(5, 7) === "01" && periodEnd.slice(5, 7) === "12";
	if (isFullYear) {
		return year;
	}
	return `${periodStart.slice(5, 7) === "01" ? "H1" : "H2"} ${year}`;
}
