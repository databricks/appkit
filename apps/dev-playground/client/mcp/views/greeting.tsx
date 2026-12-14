import { useToolResult } from "@databricks/appkit-ui/react/beta";

interface Greeting {
  message: string;
}

/** MCP App view for the `greet` tool: the smallest useful view. */
export default function Greeting() {
  const { structuredContent } = useToolResult<Greeting>();
  return <p className="p-4 text-lg">{structuredContent?.message ?? "…"}</p>;
}
