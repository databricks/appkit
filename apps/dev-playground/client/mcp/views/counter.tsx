import { useToolResult } from "@databricks/appkit-ui/react/beta/mcp";
import { useEffect, useState } from "react";

interface Counter {
  value: number;
}

/**
 * MCP App view shared by `counter`, `counter_increment` and
 * `counter_reset`. Shows every `useToolResult` field — structuredContent,
 * args, isError, callTool, theme — and calls the two visibility: "app"
 * tools the host does not offer to the model.
 */
export default function CounterView() {
  const { structuredContent, args, isError, callTool, theme } =
    useToolResult<Counter>();
  const [called, setCalled] = useState<Counter>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  // A new host result must replace the value from an earlier button press.
  useEffect(() => setCalled(undefined), [structuredContent]);

  async function call(name: string) {
    setError(undefined);
    setPending(true);
    try {
      const result = await callTool(name, {});
      if (result.isError) {
        setError(`The ${name} call failed; see the result in your host.`);
        return;
      }
      setCalled(result.structuredContent as Counter | undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  }

  const value = (called ?? structuredContent)?.value;

  return (
    <div className="flex flex-col gap-3 p-4">
      {/* appkit-ui tokens follow the dark/light class McpViewProvider sets
          on <html>, so a host theme switch is visible here. */}
      <p className="text-sm text-muted-foreground">
        theme: {theme ?? "(none reported)"} · args:{" "}
        {args ? JSON.stringify(args) : "(none)"}
      </p>
      {error && <p role="alert">{error}</p>}
      {/* A failed result (e.g. from `fail`) gets no counter controls. */}
      {isError ? (
        <p role="alert">The tool call failed. Ask the host to retry it.</p>
      ) : (
        <>
          <p className="font-mono text-4xl">{value ?? "—"}</p>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={pending}
              className="rounded border border-border px-3 py-1 text-sm hover:bg-muted disabled:opacity-50"
              onClick={() => void call("counter_increment")}
            >
              +1
            </button>
            <button
              type="button"
              disabled={pending}
              className="rounded border border-border px-3 py-1 text-sm hover:bg-muted disabled:opacity-50"
              onClick={() => void call("counter_reset")}
            >
              Reset
            </button>
          </div>
        </>
      )}
    </div>
  );
}
