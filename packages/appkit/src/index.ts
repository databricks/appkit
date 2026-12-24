/**
 * @packageDocumentation
 *
 * Core library for building Databricks applications with type-safe SQL queries,
 * plugin architecture, and React integration.
 */

// Agent types from shared
export type {
  AgentAdapter,
  AgentEvent,
  AgentInput,
  AgentRunContext,
  AgentToolDefinition,
  Message,
  Thread,
  ThreadStore,
  ToolAnnotations,
  ToolProvider,
} from "shared";
export {
  DatabricksAdapter,
  type GenerationParams,
  parseTextToolCalls,
} from "./agents/databricks";
export type {
  HostedSupervisorTool,
  SupervisorApiAdapterOptions,
  SupervisorExtension,
  SupervisorTool,
  WorkspaceClientLike,
} from "./agents/supervisor-api";
export {
  fromSupervisorApi,
  isSupervisorTool,
  SUPERVISOR_EXTENSION_KEY,
  SupervisorApiAdapter,
  supervisorTools,
} from "./agents/supervisor-api";

// Agent runtime
export { createAgent } from "./core/agent/create-agent";
export {
  type RunAgentInput,
  type RunAgentResult,
  runAgent,
} from "./core/agent/run-agent";

// Tool authoring primitives
export {
  AppKitMcpClient,
  defineTool,
  executeFromRegistry,
  type FunctionTool,
  functionToolToDefinition,
  type HostedTool,
  isFunctionTool,
  isHostedTool,
  type McpConnectAllResult,
  mcpServer,
  resolveHostedTools,
  type ToolConfig,
  type ToolContext,
  type ToolEntry,
  type ToolRegistry,
  tool,
  toolsFromRegistry,
} from "./core/agent/tools";
export type {
  CallToolResult,
  QueryRegistry,
  ToolMethod,
  ToolPlugins,
} from "./core/agent/tool-plugins";

// Agent types
export type {
  AgentAuth,
  AgentDefinition,
  AgentsPluginConfig,
  AgentTool,
  AgentTools,
  AgentToolsFn,
  AutoInheritToolsConfig,
  BaseSystemPromptOption,
  Plugins,
  PluginToolkitProvider,
  PromptContext,
  RegisteredAgent,
  ResolvedToolEntry,
  ToolkitEntry,
  ToolkitOptions,
} from "./plugins/agents";
export {
  agentIdFromMarkdownPath,
  isToolkitEntry,
  loadAgentFromFile,
  loadAgentsFromDir,
} from "./plugins/agents";

// Types from shared
export type {
  AppKitApi,
  ScopedPluginMap,
  UserScopedApp,
  BasePluginConfig,
  CacheConfig,
  DatabaseOperationContract,
  DatabricksAppKitDatabaseOperations,
  IAppRouter,
  PluginData,
  StreamExecutionSettings,
} from "shared";
export { isSQLTypeMarker, sql } from "shared";
export { CacheManager } from "./cache";
export type { JobsConnectorConfig } from "./connectors/jobs";
export type {
  DatabaseCredential,
  GenerateDatabaseCredentialRequest,
  LakebasePool,
  LakebasePoolConfig,
  LakebasePoolManager,
  RequestedClaims,
  RequestedResource,
} from "./connectors/lakebase";
// Lakebase Autoscaling connector
export {
  createLakebasePool,
  createLakebasePoolManager,
  generateDatabaseCredential,
  getLakebaseOrmConfig,
  getLakebasePgConfig,
  getUsernameWithApiLookup,
  getWorkspaceClient,
  RequestedClaimsPermissionSet,
} from "./connectors/lakebase";
export {
  type CallerContext,
  type CallerPrincipal,
  type ExecutionContext,
  type UserContext,
  ServiceContext,
  getCallerContext,
  getCurrentActorId,
  getCurrentPrincipalKey,
  getCurrentUserId,
  getExecutionContext,
  getUserContext,
  isInUserContext,
  isUserContext,
  runInCallerContext,
  runInUserContext,
} from "./context";
export { createApp } from "./core";
export { getWarehouseId } from "./resources";
export type { DatabaseRegistry } from "./database/contract";
export {
  type Schema,
  bigid,
  bigint,
  boolean,
  defineSchema,
  enumColumn,
  fk,
  id,
  integer,
  jsonb,
  text,
  timestamp,
  uuid,
  varchar,
} from "./database/schema-builder";
export type {
  DatabaseExports,
  IDatabaseConfig,
  TransactionClient,
} from "./plugins/database";
export {
  type Actor,
  type DatabaseRoutes,
  defineOperation,
  definePolicy,
  type OperationContext,
  type OperationDefinition,
  type OperationMethod,
  type OperationWireInput,
  type OperationWireOutput,
  type Policy,
  type PolicyContext,
  type PolicyDecision,
  type PolicyDenial,
} from "./plugins/database/operations";
// Errors
export {
  AppKitError,
  AuthenticationError,
  ConfigurationError,
  ConnectionError,
  DatabaseValidationError,
  type DatabaseValidationIssue,
  ExecutionError,
  IdentityExpiredError,
  InitializationError,
  ServerError,
  TunnelError,
  ValidationError,
} from "./errors";
// Plugin authoring
export {
  type ExecutionResult,
  Plugin,
  type ToPlugin,
  toPlugin,
} from "./plugin";
// Files plugin types (for custom policy authoring)
export type {
  FileAction,
  FilePolicy,
  FilePolicyUser,
  FileResource,
} from "./plugins/files/policy";
export {
  PolicyDeniedError,
  READ_ACTIONS,
  WRITE_ACTIONS,
} from "./plugins/files/policy";
export type {
  DirectoryEntry,
  DownloadResponse,
  FilesDirectoryEntry,
  FilesDownloadResponse,
} from "./plugins/files/types";
export * from "./plugins/ga-exports.generated";
export type {
  IJobsConfig,
  JobAPI,
  JobConfig,
  JobsExport,
} from "./plugins/jobs";
export type {
  EndpointConfig,
  ServingEndpointEntry,
  ServingEndpointRegistry,
  ServingFactory,
} from "./plugins/serving/types";
// Registry types and utilities for plugin manifests
export type {
  ConfigSchema,
  PluginManifest,
  ResourceEntry,
  ResourceFieldEntry,
  ResourcePermission,
  ResourceRequirement,
  ValidationResult,
} from "./registry";
export {
  defineManifest,
  getPluginManifest,
  getResourceRequirements,
  ResourceRegistry,
  ResourceType,
} from "./registry";
// Telemetry (for advanced custom telemetry)
export {
  type Counter,
  type Histogram,
  type ITelemetry,
  SeverityNumber,
  type Span,
  SpanStatusCode,
  type TelemetryConfig,
} from "./telemetry";
export {
  extractServingEndpoints,
  findServerFile,
} from "./type-generator/serving/server-file-extractor";
export { appKitServingTypesPlugin } from "./type-generator/serving/vite-plugin";
// Vite plugin and type generation
export { appKitTypesPlugin } from "./type-generator/vite-plugin";
// Workspace client wrapper (facade over the Databricks SDK). Consumers pass a
// `createWorkspaceClient()` instance to `createApp({ client })`.
export {
  ApiError,
  createWorkspaceClient,
  type WorkspaceClient,
  type WorkspaceClientOptions,
} from "./workspace-client";
