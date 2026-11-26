import { expect, test } from "bun:test";
import { ROUTINE_LEAD_MS, shouldStayAwake } from "@/always-on/awake";

const NOW = 1_000_000;
const idle = {
  enabled: true,
  working: 0,
  paused: false,
  nextRoutineAt: null,
  now: NOW,
};

test("stays awake while a bot works and lets the Mac sleep once the team is idle", () => {
  expect(shouldStayAwake({ ...idle, working: 2 })).toBe(true);
  expect(shouldStayAwake(idle)).toBe(false);
});

test("stays awake for a routine due within a few minutes, not one due later", () => {
  expect(
    shouldStayAwake({ ...idle, nextRoutineAt: NOW + ROUTINE_LEAD_MS })
  ).toBe(true);
  // Overdue counts too: croner fires it as soon as the Mac is up.
  expect(shouldStayAwake({ ...idle, nextRoutineAt: NOW - 1000 })).toBe(true);
  expect(
    shouldStayAwake({ ...idle, nextRoutineAt: NOW + ROUTINE_LEAD_MS + 1 })
  ).toBe(false);
});

test("paused, routines won't run, but turns finishing their step still hold it", () => {
  expect(
    shouldStayAwake({ ...idle, paused: true, nextRoutineAt: NOW + 1000 })
  ).toBe(false);
  expect(shouldStayAwake({ ...idle, paused: true, working: 1 })).toBe(true);
});

test("the setting turns it off whatever the team is doing", () => {
  expect(
    shouldStayAwake({
      ...idle,
      enabled: false,
      working: 3,
      nextRoutineAt: NOW,
    })
  ).toBe(false);
});
