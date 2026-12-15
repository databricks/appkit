export function mcpAllowedOrigins(
  environment: string | undefined,
  origins: string | undefined,
): string[] | undefined {
  if (environment !== "development" || !origins) return undefined;
  const allowed = origins
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  return allowed.length ? allowed : undefined;
}
