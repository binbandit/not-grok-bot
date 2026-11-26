import { spokenText } from "@/shared/plain-text";

// One voice for the whole app: reading a message stops whatever was being read.
// Holding the utterance also keeps Chromium from collecting it mid-sentence.
let reading: { itemId: string; utterance: SpeechSynthesisUtterance } | null =
  null;

export const isReading = (itemId: string) => reading?.itemId === itemId;

export function readAloud(itemId: string, markdown: string) {
  speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(spokenText(markdown));
  // Cancelling fires the previous utterance's end late, so only its own end clears it.
  const finish = () => {
    if (reading?.utterance === utterance) {
      reading = null;
    }
  };
  utterance.addEventListener("end", finish);
  utterance.addEventListener("error", finish);
  reading = { itemId, utterance };
  speechSynthesis.speak(utterance);
}

export function stopReading() {
  reading = null;
  speechSynthesis.cancel();
}
