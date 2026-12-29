// Asks for one line at a time. Keeps one reader for the whole command, because
// lines piped in together would otherwise be lost between two questions.
import { createInterface } from "node:readline";

export function createAsk(input, output) {
  let lines;
  let reader;
  return {
    // null when there is nobody to answer (end of input)
    async ask(question) {
      output.write(question);
      reader ??= createInterface({ input, terminal: false });
      lines ??= reader[Symbol.asyncIterator]();
      const { value, done } = await lines.next();
      return done ? null : value.trim();
    },
    close() {
      reader?.close();
      input.unref?.();
    },
  };
}

export const isYes = (answer) => /^(y|yes)$/i.test(answer ?? "");
