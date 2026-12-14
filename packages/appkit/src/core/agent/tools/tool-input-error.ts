import { AsyncLocalStorage } from "node:async_hooks";

const reports = new AsyncLocalStorage<{ message?: string }>();

/**
 * Report that a tool call's arguments are invalid, and return `message`.
 *
 * The return value is the same string tools have always returned, so an agent
 * still hands it to the model to self-correct. A caller that runs the tool
 * inside {@link captureToolInputError} (the MCP plugin) also learns that the
 * call failed, without guessing from the text.
 */
export function toolInputError(message: string): string {
  const report = reports.getStore();
  if (report) report.message = message;
  return message;
}

/**
 * Run one tool call and return its result plus the message of any
 * {@link toolInputError} it reported.
 *
 * shortcut: a report anywhere in the call counts, so a tool that calls another
 * tool with invalid arguments and recovers is still reported as failed; scope
 * reports per tool if a served tool ever needs that.
 */
export async function captureToolInputError<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; inputError?: string }> {
  const report: { message?: string } = {};
  const result = await reports.run(report, fn);
  return { result, inputError: report.message };
}
