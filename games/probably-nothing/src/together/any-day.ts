/** The day the railway opened. */
export const DAY_ONE = "2015-07-30";
const DAY_MILLISECONDS = 86_400_000;
/** Days since the first one. */
export const daysSince = (day: string): number => Math.round((Date.parse(day) - Date.parse(DAY_ONE)) / DAY_MILLISECONDS);
export const dayAfter = (days: number): string => new Date(Date.parse(DAY_ONE) + days * DAY_MILLISECONDS).toISOString().slice(0, 10);
