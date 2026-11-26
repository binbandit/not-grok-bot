import { expect, test } from "bun:test";
import { describeCron, listTime, thoughtFor } from "./format";

test("thoughtFor rounds to seconds and minutes", () => {
  expect(thoughtFor(300)).toBe("Thought for a moment");
  expect(thoughtFor(12_400)).toBe("Thought for 12s");
  expect(thoughtFor(59_600)).toBe("Thought for 1m");
  expect(thoughtFor(65_000)).toBe("Thought for 1m 5s");
});

test("describeCron reads the schedules the routine editor writes", () => {
  expect(describeCron("41 8 * * 0")).toBe("Every Sunday at 8:41 AM");
  expect(describeCron("0 9 * * 1-5")).toBe("Weekdays at 9:00 AM");
  expect(describeCron("30 7 * * *")).toBe("Every day at 7:30 AM");
  expect(describeCron("15 * * * *")).toBe("Every hour at :15");
  expect(describeCron("*/10 * * * *")).toBe("Every 10 minutes");
  expect(describeCron("0 0 1 * *")).toBe("0 0 1 * *");
});

test("listTime uses yesterday and weekdays like Messages", () => {
  const now = new Date(2026, 10, 26, 12, 0).getTime();
  expect(listTime(new Date(2026, 10, 25, 9, 0).getTime(), now)).toBe(
    "Yesterday"
  );
  expect(listTime(new Date(2026, 10, 22, 9, 0).getTime(), now)).toBe("Sunday");
});
