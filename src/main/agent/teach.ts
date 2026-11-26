import { describeError } from "@/errors";

const NAME_LINE = /^\s*name:\s*(?<value>.+)$/imu;
const DESCRIPTION_LINE = /^\s*description:\s*(?<value>.+)$/imu;

export type SkillSketch = { name: string; description: string; body: string };

/** Parses the "Name: … / Description: … / --- / body" format the drafting prompt asks for. */
export function parseSkillDraft(text: string): SkillSketch | null {
  const name = NAME_LINE.exec(text)?.groups?.value?.trim();
  const description = DESCRIPTION_LINE.exec(text)?.groups?.value?.trim();
  const divider = text.indexOf("\n---");
  const body = divider === -1 ? "" : text.slice(divider + 4).trim();
  return name && description && body ? { name, description, body } : null;
}

/** Asks the team's model for one answer, with no tools. */
type Complete = (request: {
  instructions: string;
  prompt: string;
}) => Promise<string>;

/** Turns a recorded demonstration into a draft skill the human reviews before saving. */
export async function draftSkill(
  complete: Complete,
  goal: string,
  steps: string[]
): Promise<SkillSketch | { error: string }> {
  try {
    const text = await complete({
      instructions:
        "You turn a recorded browser demonstration into a reusable skill for an AI teammate who drives a browser with snapshot refs. Generalize from the single example: name what varies, add decision rules, failure handling, and when to ask the human for approval.",
      prompt: `Goal, in the human's words: ${goal || "(not given)"}

Recorded steps:
${steps.map((step, i) => `${i + 1}. ${step}`).join("\n")}

Reply in exactly this format:
Name: <short title, under 6 words>
Description: <one sentence: when to use it>
---
<numbered steps in markdown, then a short "Watch out for" list>`,
    });
    return (
      parseSkillDraft(text) ?? {
        error:
          "The model didn't return a skill in the expected format. Try again.",
      }
    );
  } catch (error) {
    return { error: describeError(error) };
  }
}
