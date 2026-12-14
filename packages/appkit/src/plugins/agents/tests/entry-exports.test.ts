import { describe, expect, expectTypeOf, test } from "vitest";
import type { z } from "zod";

import * as beta from "../../../beta";
import * as main from "../../../index";

describe("agent entry exports", () => {
  test.each([
    "agents",
    "createAgent",
    "runAgent",
    "tool",
    "mcpServer",
    "defineTool",
    "AppKitMcpClient",
    "executeFromRegistry",
    "functionToolToDefinition",
    "isFunctionTool",
    "isHostedTool",
    "resolveHostedTools",
    "toolsFromRegistry",
    "DatabricksAdapter",
    "parseTextToolCalls",
    "fromSupervisorApi",
    "isSupervisorTool",
    "SUPERVISOR_EXTENSION_KEY",
    "SupervisorApiAdapter",
    "supervisorTools",
    "agentIdFromMarkdownPath",
    "isToolkitEntry",
    "loadAgentFromFile",
    "loadAgentsFromDir",
  ] as const)("%s is the same binding", (name) => {
    expect(main[name]).toBeDefined();
    expect(beta[name]).toBe(main[name]);
  });

  test("agent types match", () => {
    expectTypeOf<main.AgentAdapter>().toEqualTypeOf<beta.AgentAdapter>();
    expectTypeOf<main.AgentEvent>().toEqualTypeOf<beta.AgentEvent>();
    expectTypeOf<main.AgentInput>().toEqualTypeOf<beta.AgentInput>();
    expectTypeOf<main.AgentRunContext>().toEqualTypeOf<beta.AgentRunContext>();
    expectTypeOf<main.AgentToolDefinition>().toEqualTypeOf<beta.AgentToolDefinition>();
    expectTypeOf<main.Message>().toEqualTypeOf<beta.Message>();
    expectTypeOf<main.Thread>().toEqualTypeOf<beta.Thread>();
    expectTypeOf<main.ThreadStore>().toEqualTypeOf<beta.ThreadStore>();
    expectTypeOf<main.ToolAnnotations>().toEqualTypeOf<beta.ToolAnnotations>();
    expectTypeOf<main.ToolProvider>().toEqualTypeOf<beta.ToolProvider>();
    expectTypeOf<main.GenerationParams>().toEqualTypeOf<beta.GenerationParams>();
    expectTypeOf<main.HostedSupervisorTool>().toEqualTypeOf<beta.HostedSupervisorTool>();
    expectTypeOf<main.SupervisorApiAdapterOptions>().toEqualTypeOf<beta.SupervisorApiAdapterOptions>();
    expectTypeOf<main.SupervisorExtension>().toEqualTypeOf<beta.SupervisorExtension>();
    expectTypeOf<main.SupervisorTool>().toEqualTypeOf<beta.SupervisorTool>();
    expectTypeOf<main.WorkspaceClientLike>().toEqualTypeOf<beta.WorkspaceClientLike>();
    expectTypeOf<main.RunAgentInput>().toEqualTypeOf<beta.RunAgentInput>();
    expectTypeOf<main.RunAgentResult>().toEqualTypeOf<beta.RunAgentResult>();
    expectTypeOf<main.FunctionTool>().toEqualTypeOf<beta.FunctionTool>();
    expectTypeOf<main.HostedTool>().toEqualTypeOf<beta.HostedTool>();
    expectTypeOf<main.McpConnectAllResult>().toEqualTypeOf<beta.McpConnectAllResult>();
    expectTypeOf<main.ToolConfig<z.ZodString>>().toEqualTypeOf<
      beta.ToolConfig<z.ZodString>
    >();
    expectTypeOf<main.ToolEntry>().toEqualTypeOf<beta.ToolEntry>();
    expectTypeOf<main.ToolRegistry>().toEqualTypeOf<beta.ToolRegistry>();
    expectTypeOf<main.AgentAuth>().toEqualTypeOf<beta.AgentAuth>();
    expectTypeOf<main.AgentDefinition>().toEqualTypeOf<beta.AgentDefinition>();
    expectTypeOf<main.AgentsPluginConfig>().toEqualTypeOf<beta.AgentsPluginConfig>();
    expectTypeOf<main.AgentTool>().toEqualTypeOf<beta.AgentTool>();
    expectTypeOf<main.AgentTools>().toEqualTypeOf<beta.AgentTools>();
    expectTypeOf<main.AgentToolsFn>().toEqualTypeOf<beta.AgentToolsFn>();
    expectTypeOf<main.AutoInheritToolsConfig>().toEqualTypeOf<beta.AutoInheritToolsConfig>();
    expectTypeOf<main.BaseSystemPromptOption>().toEqualTypeOf<beta.BaseSystemPromptOption>();
    expectTypeOf<main.Plugins>().toEqualTypeOf<beta.Plugins>();
    expectTypeOf<main.PluginToolkitProvider>().toEqualTypeOf<beta.PluginToolkitProvider>();
    expectTypeOf<main.PromptContext>().toEqualTypeOf<beta.PromptContext>();
    expectTypeOf<main.RegisteredAgent>().toEqualTypeOf<beta.RegisteredAgent>();
    expectTypeOf<main.ResolvedToolEntry>().toEqualTypeOf<beta.ResolvedToolEntry>();
    expectTypeOf<main.ToolkitEntry>().toEqualTypeOf<beta.ToolkitEntry>();
    expectTypeOf<main.ToolkitOptions>().toEqualTypeOf<beta.ToolkitOptions>();
  });
});
