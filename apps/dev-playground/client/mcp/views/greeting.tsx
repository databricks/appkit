import { useToolResult } from "@databricks/appkit-ui/react/beta/mcp";

interface Greeting {
  message: string;
}

/** MCP App view for the `greet` tool: the smallest useful view. */
export default function Greeting() {
  const { structuredContent, isError } = useToolResult<Greeting>();
  if (isError) {
    return (
      <p role="alert" className="p-4">
        The greet call failed.
      </p>
    );
  }
  return <p className="p-4 text-lg">{structuredContent?.message ?? "…"}</p>;
}
