/** Locale-aware month and weekday names (English always included as fallback). */

export interface DateNameTables {
  locale: string;
  months: Record<string, number>;
  weekdays: Record<string, number>;
  monthDayRe: RegExp;
  dayMonthRe: RegExp;
  weekdayRe: RegExp;
}

const EN_MONTHS: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

// 0 = Sunday.
const EN_WEEKDAYS: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

const EN_MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const EN_WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const cache = new Map<string, DateNameTables>();
let resolvedLocale: string | null = null;

function defaultLocale(): string {
  if (resolvedLocale === null) {
    try {
      resolvedLocale = Intl.DateTimeFormat().resolvedOptions().locale || "en-US";
    } catch {
      resolvedLocale = "en-US";
    }
  }
  return resolvedLocale;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function addFormatNames(
  target: Record<string, number>,
  formatter: Intl.DateTimeFormat,
  months: boolean,
): void {
  for (let i = 0; i < (months ? 12 : 7); i++) {
    const date = months
      ? new Date(2020, i, 15, 12)
      : new Date(2020, 0, 5 + i, 12);
    let name = formatter.format(date).trim().toLowerCase();
    if (name.length === 0) continue;
    const value = months ? i + 1 : i;
    target[name] = value;
    const withoutDot = name.replace(/\.$/, "");
    if (withoutDot.length > 0) target[withoutDot] = value;
  }
}

function altPattern(map: Record<string, number>): string {
  return Object.keys(map)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegex)
    .join("|");
}

export function getDateNameTables(localeInput?: string): DateNameTables {
  const locale = localeInput?.trim() || defaultLocale();
  const cached = cache.get(locale);
  if (cached) return cached;

  const months: Record<string, number> = { ...EN_MONTHS };
  const weekdays: Record<string, number> = { ...EN_WEEKDAYS };
  try {
    const base = locale.toLowerCase().startsWith("en") ? "en-US" : locale;
    if (base !== "en-US") {
      const longMonths = new Intl.DateTimeFormat(base, { month: "long", calendar: "gregory" });
      const shortMonths = new Intl.DateTimeFormat(base, { month: "short", calendar: "gregory" });
      addFormatNames(months, longMonths, true);
      addFormatNames(months, shortMonths, true);
      const longDays = new Intl.DateTimeFormat(base, { weekday: "long", calendar: "gregory" });
      const shortDays = new Intl.DateTimeFormat(base, { weekday: "short", calendar: "gregory" });
      addFormatNames(weekdays, longDays, false);
      addFormatNames(weekdays, shortDays, false);
    }
  } catch {
    // Unknown locale: English fallback still works.
  }
  // Guarantee English names even on unusual Intl environments.
  for (let i = 0; i < 12; i++) {
    const long = EN_MONTH_NAMES[i]!.toLocaleLowerCase();
    const short = long.slice(0, 3);
    if (months[long] === undefined) months[long] = i + 1;
    if (months[short] === undefined) months[short] = i + 1;
  }
  for (let i = 0; i < 7; i++) {
    const long = EN_WEEKDAY_NAMES[i]!.toLocaleLowerCase();
    const short = long.slice(0, 3);
    if (weekdays[long] === undefined) weekdays[long] = i;
    if (weekdays[short] === undefined) weekdays[short] = i;
  }

  const monthAlt = altPattern(months);
  const weekdayAlt = altPattern(weekdays);
  const tables: DateNameTables = {
    locale,
    months,
    weekdays,
    monthDayRe: new RegExp(`((?:${monthAlt}))[ \\t]+(\\d{1,2})`, "iy"),
    dayMonthRe: new RegExp(`(\\d{1,2})[ \\t]+((?:${monthAlt}))`, "iy"),
    weekdayRe: new RegExp(`(?:${weekdayAlt})`, "iy"),
  };
  cache.set(locale, tables);
  return tables;
}
