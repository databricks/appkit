/** Extract the scope list from the Databricks API's missing-scope error. */
export function getRequiredScopes(error: unknown): string | undefined {
  let message: string;
  try {
    message = error instanceof Error ? error.message : String(error);
  } catch {
    return undefined; // a thrown value with no string form, e.g. Object.create(null)
  }
  const match = message.match(/required scopes?:\s*([^[\]]+)/i);
  return match?.[1].trim().replace(/\s+/g, " ");
}
