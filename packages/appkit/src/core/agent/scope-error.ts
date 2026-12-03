/** Extract the scope list from the Databricks API's missing-scope error. */
export function getRequiredScopes(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : String(error);
  const match = message.match(/required scopes?:\s*([^[\]]+)/i);
  return match?.[1].trim().replace(/\s+/g, " ");
}
