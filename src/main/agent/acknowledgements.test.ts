import { expect, test } from "bun:test";
import { isAcknowledgement } from "@/agent/acknowledgements";

test("thanks and 'on it' only acknowledge", () => {
  for (const text of [
    "Thanks!",
    "thank you so much",
    "Thanks, got it.",
    "On it 👍",
    "👍",
    "@Researcher thanks for the summary!",
    "Thanks Sam",
    "Cheers for that",
    "Sounds good. Will do!",
    "Great work, thanks",
    "OK",
    "You're welcome!",
  ]) {
    expect(isAcknowledgement(text)).toBe(true);
  }
});

test("anything with a question, a request or news in it needs an answer", () => {
  for (const text of [
    "Thanks! Can you also check the login page?",
    "Thanks, now merge it",
    "thanks for fixing the build now merge it",
    "Done: the tests pass.",
    "Ok?",
    "Got it. The deploy failed on step 3, so I rolled back.",
    "Please review fix-login",
    `Thanks ${"so ".repeat(40)}much`,
  ]) {
    expect(isAcknowledgement(text)).toBe(false);
  }
});
