const DAY = 86_400_000;
const WHITESPACE = /\s+/u;
const DIGITS = /^\d+$/u;

/** Midnight of the day `time` falls on. Times shown as "Today" or "Yesterday" change with it. */
export const startOfDay = (time: number) => {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
};

const clock = (time: number) =>
  new Date(time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** Sidebar timestamps: "10:51 PM", "Yesterday", "Sunday", or a date. */
export function listTime(time: number, now = Date.now()) {
  const days = Math.round((startOfDay(now) - startOfDay(time)) / DAY);
  if (days <= 0) {
    return clock(time);
  }
  if (days === 1) {
    return "Yesterday";
  }
  if (days < 7) {
    return new Date(time).toLocaleDateString([], { weekday: "long" });
  }
  return new Date(time).toLocaleDateString([], {
    month: "numeric",
    day: "numeric",
    year: "2-digit",
  });
}

/** Chat separators: "Today 6:41 PM", "Yesterday 9:12 AM", "Sunday 7:00 PM", "Nov 20, 7:00 PM". */
export function separatorTime(time: number, now = Date.now()) {
  const days = Math.round((startOfDay(now) - startOfDay(time)) / DAY);
  if (days <= 0) {
    return `Today ${clock(time)}`;
  }
  if (days === 1) {
    return `Yesterday ${clock(time)}`;
  }
  if (days < 7) {
    return `${new Date(time).toLocaleDateString([], { weekday: "long" })} ${clock(time)}`;
  }
  return `${new Date(time).toLocaleDateString([], { month: "short", day: "numeric" })}, ${clock(time)}`;
}

/** When something last happened, inside a sentence: "3:40 PM", "yesterday 9:12 AM", "Sunday 7:00 PM", "Nov 20, 7:00 PM". */
export function atTime(time: number, now = Date.now()) {
  const days = Math.round((startOfDay(now) - startOfDay(time)) / DAY);
  if (days <= 0) {
    return clock(time);
  }
  return days === 1 ? `yesterday ${clock(time)}` : separatorTime(time, now);
}

/** How long a bot thought: "Thought for 12s", "Thought for 1m 5s", or "Thought for a moment". */
export function thoughtFor(ms: number) {
  const seconds = Math.round(ms / 1000);
  if (seconds < 1) {
    return "Thought for a moment";
  }
  if (seconds < 60) {
    return `Thought for ${seconds}s`;
  }
  const rest = seconds % 60;
  return `Thought for ${Math.floor(seconds / 60)}m${rest ? ` ${rest}s` : ""}`;
}

export function bytes(size: number) {
  if (size < 1024) {
    return `${size} B`;
  }
  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(1)} KB`;
  }
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

/** Plain-English reading of the cron shapes the routine editor produces; falls back to the expression. */
export function describeCron(cron: string): string {
  const [minute, hour, dayOfMonth, month, weekday] = cron
    .trim()
    .split(WHITESPACE);
  const at = (h: string, m: string) => {
    const date = new Date();
    date.setHours(Number(h), Number(m), 0, 0);
    return clock(date.getTime());
  };
  const numeric = (value: string | undefined) =>
    value !== undefined && DIGITS.test(value);
  if (
    minute?.startsWith("*/") &&
    hour === "*" &&
    dayOfMonth === "*" &&
    month === "*" &&
    weekday === "*"
  ) {
    return `Every ${minute.slice(2)} minutes`;
  }
  if (
    numeric(minute) &&
    hour === "*" &&
    dayOfMonth === "*" &&
    month === "*" &&
    weekday === "*"
  ) {
    return `Every hour at :${minute?.padStart(2, "0")}`;
  }
  if (numeric(minute) && numeric(hour) && dayOfMonth === "*" && month === "*") {
    const time = at(hour as string, minute as string);
    if (weekday === "*") {
      return `Every day at ${time}`;
    }
    if (weekday === "1-5") {
      return `Weekdays at ${time}`;
    }
    if (numeric(weekday)) {
      return `Every ${WEEKDAYS[Number(weekday) % 7]} at ${time}`;
    }
  }
  return cron;
}
