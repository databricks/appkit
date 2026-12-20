// Beta APIs may change between minor releases.
// Graduated agents and database exports remain as deprecated aliases.
// Plugin factories are generated from manifest stability by tools/generate-plugin-entries.ts.

// Agent types from shared
export type {
  /** @deprecated Import from "@databricks/appkit" instead. */
  AgentAdapter,
  /** @deprecated Import from "@databricks/appkit" instead. */
  AgentEvent,
  /** @deprecated Import from "@databricks/appkit" instead. */
  AgentInput,
  /** @deprecated Import from "@databricks/appkit" instead. */
  AgentRunContext,
  /** @deprecated Import from "@databricks/appkit" instead. */
  AgentToolDefinition,
  /** @deprecated Import from "@databricks/appkit" instead. */
  Message,
  /** @deprecated Import from "@databricks/appkit" instead. */
  Thread,
  /** @deprecated Import from "@databricks/appkit" instead. */
  ThreadStore,
  /** @deprecated Import from "@databricks/appkit" instead. */
  ToolAnnotations,
  /** @deprecated Import from "@databricks/appkit" instead. */
  ToolProvider,
} from "shared";
export {
  /** @deprecated Import from "@databricks/appkit" instead. */
  DatabricksAdapter,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type GenerationParams,
  /** @deprecated Import from "@databricks/appkit" instead. */
  parseTextToolCalls,
} from "./agents/databricks";
export type {
  /** @deprecated Import from "@databricks/appkit" instead. */
  HostedSupervisorTool,
  /** @deprecated Import from "@databricks/appkit" instead. */
  SupervisorApiAdapterOptions,
  /** @deprecated Import from "@databricks/appkit" instead. */
  SupervisorExtension,
  /** @deprecated Import from "@databricks/appkit" instead. */
  SupervisorTool,
  /** @deprecated Import from "@databricks/appkit" instead. */
  WorkspaceClientLike,
} from "./agents/supervisor-api";
export {
  /** @deprecated Import from "@databricks/appkit" instead. */
  fromSupervisorApi,
  /** @deprecated Import from "@databricks/appkit" instead. */
  isSupervisorTool,
  /** @deprecated Import from "@databricks/appkit" instead. */
  SUPERVISOR_EXTENSION_KEY,
  /** @deprecated Import from "@databricks/appkit" instead. */
  SupervisorApiAdapter,
  /** @deprecated Import from "@databricks/appkit" instead. */
  supervisorTools,
} from "./agents/supervisor-api";

// Agent runtime
export {
  /** @deprecated Import from "@databricks/appkit" instead. */
  createAgent,
} from "./core/agent/create-agent";
export {
  /** @deprecated Import from "@databricks/appkit" instead. */
  type RunAgentInput,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type RunAgentResult,
  /** @deprecated Import from "@databricks/appkit" instead. */
  runAgent,
} from "./core/agent/run-agent";

// Tool authoring primitives
export {
  /** @deprecated Import from "@databricks/appkit" instead. */
  AppKitMcpClient,
  /** @deprecated Import from "@databricks/appkit" instead. */
  defineTool,
  /** @deprecated Import from "@databricks/appkit" instead. */
  executeFromRegistry,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type FunctionTool,
  /** @deprecated Import from "@databricks/appkit" instead. */
  functionToolToDefinition,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type HostedTool,
  /** @deprecated Import from "@databricks/appkit" instead. */
  isFunctionTool,
  /** @deprecated Import from "@databricks/appkit" instead. */
  isHostedTool,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type McpConnectAllResult,
  /** @deprecated Import from "@databricks/appkit" instead. */
  mcpServer,
  /** @deprecated Import from "@databricks/appkit" instead. */
  resolveHostedTools,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type ToolConfig,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type ToolContext,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type ToolEntry,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type ToolRegistry,
  /** @deprecated Import from "@databricks/appkit" instead. */
  tool,
  /** @deprecated Import from "@databricks/appkit" instead. */
  toolsFromRegistry,
} from "./core/agent/tools";

// Agent evaluation (eve-style authoring, reports to MLflow)
export * from "./evals";
// Agent types
export type {
  /** @deprecated Import from "@databricks/appkit" instead. */
  AgentAuth,
  /** @deprecated Import from "@databricks/appkit" instead. */
  AgentDefinition,
  /** @deprecated Import from "@databricks/appkit" instead. */
  AgentsPluginConfig,
  /** @deprecated Import from "@databricks/appkit" instead. */
  AgentTool,
  /** @deprecated Import from "@databricks/appkit" instead. */
  AgentTools,
  /** @deprecated Import from "@databricks/appkit" instead. */
  AgentToolsFn,
  /** @deprecated Import from "@databricks/appkit" instead. */
  AutoInheritToolsConfig,
  /** @deprecated Import from "@databricks/appkit" instead. */
  BaseSystemPromptOption,
  /** @deprecated Import from "@databricks/appkit" instead. */
  Plugins,
  /** @deprecated Import from "@databricks/appkit" instead. */
  PluginToolkitProvider,
  /** @deprecated Import from "@databricks/appkit" instead. */
  PromptContext,
  /** @deprecated Import from "@databricks/appkit" instead. */
  RegisteredAgent,
  /** @deprecated Import from "@databricks/appkit" instead. */
  ResolvedToolEntry,
  /** @deprecated Import from "@databricks/appkit" instead. */
  ToolkitEntry,
  /** @deprecated Import from "@databricks/appkit" instead. */
  ToolkitOptions,
} from "./plugins/agents";
export {
  /** @deprecated Import from "@databricks/appkit" instead. */
  agents,
  /** @deprecated Import from "@databricks/appkit" instead. */
  agentIdFromMarkdownPath,
  /** @deprecated Import from "@databricks/appkit" instead. */
  isToolkitEntry,
  /** @deprecated Import from "@databricks/appkit" instead. */
  loadAgentFromFile,
  /** @deprecated Import from "@databricks/appkit" instead. */
  loadAgentsFromDir,
} from "./plugins/agents";
// AI Search plugin config and query types (the `aiSearch` binding
// itself is exported via the generated barrel above).
export type {
  IAiSearchConfig,
  IndexConfig,
  RerankerConfig,
  SearchFilters,
  SearchRequest,
  SearchResponse,
  SearchResult,
} from "./plugins/ai-search/types";
export * from "./plugins/beta-exports.generated";

export {
  /** @deprecated Import from "@databricks/appkit" instead. */
  bigid,
  /** @deprecated Import from "@databricks/appkit" instead. */
  bigint,
  /** @deprecated Import from "@databricks/appkit" instead. */
  boolean,
  /** @deprecated Import from "@databricks/appkit" instead. */
  defineSchema,
  /** @deprecated Import from "@databricks/appkit" instead. */
  enumColumn,
  /** @deprecated Import from "@databricks/appkit" instead. */
  fk,
  /** @deprecated Import from "@databricks/appkit" instead. */
  id,
  /** @deprecated Import from "@databricks/appkit" instead. */
  integer,
  /** @deprecated Import from "@databricks/appkit" instead. */
  jsonb,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type Schema,
  /** @deprecated Import from "@databricks/appkit" instead. */
  text,
  /** @deprecated Import from "@databricks/appkit" instead. */
  timestamp,
  /** @deprecated Import from "@databricks/appkit" instead. */
  uuid,
  /** @deprecated Import from "@databricks/appkit" instead. */
  varchar,
} from "./database/schema-builder";
export {
  /** @deprecated Import from "@databricks/appkit" instead. */
  database,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type DatabaseExports,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type IDatabaseConfig,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type TransactionClient,
} from "./plugins/database";
export type {
  /** @deprecated Import from "@databricks/appkit" instead. */
  DatabaseOperationContract,
  /** @deprecated Import from "@databricks/appkit" instead. */
  DatabricksAppKitDatabaseOperations,
} from "shared";
export {
  /** @deprecated Import from "@databricks/appkit" instead. */
  type Actor,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type DatabaseRoutes,
  /** @deprecated Import from "@databricks/appkit" instead. */
  defineOperation,
  /** @deprecated Import from "@databricks/appkit" instead. */
  definePolicy,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type OperationContext,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type OperationDefinition,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type OperationMethod,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type OperationWireInput,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type OperationWireOutput,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type Policy,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type PolicyContext,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type PolicyDecision,
  /** @deprecated Import from "@databricks/appkit" instead. */
  type PolicyDenial,
} from "./plugins/database/operations";

// The mcp factory ships via the generated barrel above; the views Vite plugin
// is not a plugin factory, so it stays a hand export.
export type { McpPluginConfig } from "./plugins/mcp";
export { appKitMcpViewsPlugin } from "./plugins/mcp/vite-plugin";
