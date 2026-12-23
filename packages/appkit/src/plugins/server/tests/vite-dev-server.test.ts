import { createServer } from "node:http";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// Use vi.hoisted to define mock functions that can be used in vi.mock
const {
  mockExistsSync,
  mockReadFileSync,
  mockViteMiddlewares,
  mockTransformIndexHtml,
  mockSsrFixStacktrace,
  mockViteClose,
  mockCreateServer,
  mockLoadConfigFromFile,
} = vi.hoisted(() => ({
  mockExistsSync: vi.fn(),
  mockReadFileSync: vi.fn(),
  mockViteMiddlewares: { name: "viteMiddlewares" },
  mockTransformIndexHtml: vi.fn(),
  mockSsrFixStacktrace: vi.fn(),
  mockViteClose: vi.fn(),
  mockCreateServer: vi.fn(),
  mockLoadConfigFromFile: vi.fn(),
}));

// Mock fs
vi.mock("node:fs", () => ({
  default: {
    existsSync: mockExistsSync,
    readFileSync: mockReadFileSync,
  },
}));

// Mock vite
vi.mock("vite", () => ({
  createServer: mockCreateServer,
  loadConfigFromFile: mockLoadConfigFromFile,
  mergeConfig: vi.fn((a, b) => ({ ...a, ...b })),
}));

// Mock @vitejs/plugin-react
vi.mock("@vitejs/plugin-react", () => ({
  default: vi.fn().mockReturnValue({ name: "react" }),
}));

// Mock mergeConfigDedup
vi.mock("@/utils", () => ({
  mergeConfigDedup: vi.fn((userConfig, coreConfig, _mergeConfig) => ({
    ...userConfig,
    ...coreConfig,
  })),
}));

import { mergeConfigDedup } from "@/utils";

import { ViteDevServer } from "../vite-dev-server";

describe("ViteDevServer", () => {
  const httpServer = createServer();
  let mockApp: any;
  let mockRes: any;
  let mockNext: any;

  beforeEach(() => {
    vi.clearAllMocks();

    mockApp = {
      use: vi.fn(),
    };

    mockRes = {
      status: vi.fn().mockReturnThis(),
      set: vi.fn().mockReturnThis(),
      end: vi.fn(),
    };

    mockNext = vi.fn();

    // Default: client directory exists with vite.config.ts and index.html
    mockExistsSync.mockImplementation((p: string) => {
      return (
        p.includes("client/vite.config.ts") || p.includes("client/index.html")
      );
    });
    mockReadFileSync.mockReturnValue("<html><body></body></html>");
    mockTransformIndexHtml.mockResolvedValue(
      "<html><body>transformed</body></html>",
    );
    mockLoadConfigFromFile.mockResolvedValue({ config: {} });
    mockCreateServer.mockResolvedValue({
      middlewares: mockViteMiddlewares,
      transformIndexHtml: mockTransformIndexHtml,
      ssrFixStacktrace: mockSsrFixStacktrace,
      close: mockViteClose,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  describe("constructor", () => {
    test("should store express app", () => {
      const server = new ViteDevServer(mockApp);
      expect(server).toBeDefined();
    });
  });

  describe("setup", () => {
    test("should create Vite server with middleware mode", async () => {
      vi.stubEnv("VITE_CLIENT_PORT", undefined);
      const server = new ViteDevServer(mockApp);

      await server.setup(httpServer);

      expect(mockCreateServer).toHaveBeenCalledWith(
        expect.objectContaining({
          server: expect.objectContaining({
            middlewareMode: true,
            hmr: { server: httpServer },
          }),
        }),
      );
    });

    test("attaches HMR to each HTTP server and preserves the client port", async () => {
      vi.stubEnv("VITE_CLIENT_PORT", "8443");
      const otherHttpServer = createServer();

      await new ViteDevServer(mockApp).setup(httpServer);
      await new ViteDevServer(mockApp).setup(otherHttpServer);

      expect(mockCreateServer).toHaveBeenCalledTimes(2);
      expect(mockCreateServer.mock.calls[0][0].server.hmr.server).toBe(
        httpServer,
      );
      expect(mockCreateServer.mock.calls[1][0].server.hmr.server).toBe(
        otherHttpServer,
      );
      expect(mockCreateServer.mock.calls[0][0].server.hmr.clientPort).toBe(
        "8443",
      );
      expect(mockCreateServer.mock.calls[1][0].server.hmr.clientPort).toBe(
        "8443",
      );
    });

    test("should load user vite config", async () => {
      const server = new ViteDevServer(mockApp);

      await server.setup(httpServer);

      expect(mockLoadConfigFromFile).toHaveBeenCalledWith(
        { mode: "development", command: "serve" },
        undefined,
        expect.any(String),
      );
    });

    // mergeConfigDedup keeps the first plugin of each name, so the app's own
    // react() (the template's carries the React Compiler) must come first.
    test("should give the user vite config's plugins precedence", async () => {
      const userConfig = { plugins: [{ name: "vite:react-babel" }] };
      mockLoadConfigFromFile.mockResolvedValue({ config: userConfig });
      const server = new ViteDevServer(mockApp);

      await server.setup(httpServer);

      expect(mergeConfigDedup).toHaveBeenCalledWith(
        userConfig,
        expect.objectContaining({ plugins: expect.any(Array) }),
        expect.any(Function),
      );
    });

    test("should register Vite middlewares", async () => {
      const server = new ViteDevServer(mockApp);

      await server.setup(httpServer);

      expect(mockApp.use).toHaveBeenCalledWith(mockViteMiddlewares);
    });

    test("should register SPA fallback handler", async () => {
      const server = new ViteDevServer(mockApp);

      await server.setup(httpServer);

      expect(mockApp.use).toHaveBeenCalledWith("*", expect.any(Function));
    });
  });

  describe("SPA fallback handler", () => {
    test("should skip API routes", async () => {
      const server = new ViteDevServer(mockApp);
      await server.setup(httpServer);

      const fallbackHandler = mockApp.use.mock.calls.find(
        (call: any[]) => call[0] === "*",
      )[1];

      await fallbackHandler({ originalUrl: "/api/test" }, mockRes, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(mockRes.status).not.toHaveBeenCalled();
    });

    test("should skip query routes", async () => {
      const server = new ViteDevServer(mockApp);
      await server.setup(httpServer);

      const fallbackHandler = mockApp.use.mock.calls.find(
        (call: any[]) => call[0] === "*",
      )[1];

      await fallbackHandler({ originalUrl: "/query/test" }, mockRes, mockNext);

      expect(mockNext).toHaveBeenCalled();
    });

    test("should serve transformed index.html for non-API routes", async () => {
      const server = new ViteDevServer(mockApp);
      await server.setup(httpServer);

      const fallbackHandler = mockApp.use.mock.calls.find(
        (call: any[]) => call[0] === "*",
      )[1];

      await fallbackHandler({ originalUrl: "/some/page" }, mockRes, mockNext);

      expect(mockTransformIndexHtml).toHaveBeenCalledWith(
        "/some/page",
        expect.any(String),
      );
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.set).toHaveBeenCalledWith({ "Content-Type": "text/html" });
      expect(mockRes.end).toHaveBeenCalled();
    });

    test("should handle errors with ssrFixStacktrace", async () => {
      const error = new Error("Transform error");
      mockTransformIndexHtml.mockRejectedValueOnce(error);

      const server = new ViteDevServer(mockApp);
      await server.setup(httpServer);

      const fallbackHandler = mockApp.use.mock.calls.find(
        (call: any[]) => call[0] === "*",
      )[1];

      await fallbackHandler({ originalUrl: "/" }, mockRes, mockNext);

      expect(mockSsrFixStacktrace).toHaveBeenCalledWith(error);
      expect(mockNext).toHaveBeenCalledWith(error);
    });
  });

  describe("findClientRoot", () => {
    test("should find client directory with vite.config.ts and index.html", async () => {
      mockExistsSync.mockImplementation((p: string) => {
        return (
          p.includes("client/vite.config.ts") || p.includes("client/index.html")
        );
      });

      const server = new ViteDevServer(mockApp);
      await server.setup(httpServer);

      expect(mockCreateServer).toHaveBeenCalledWith(
        expect.objectContaining({
          root: expect.stringContaining("client"),
        }),
      );
    });

    test("should find src directory with vite.config.ts and index.html", async () => {
      mockExistsSync.mockImplementation((p: string) => {
        return p.includes("src/vite.config.ts") || p.includes("src/index.html");
      });

      const server = new ViteDevServer(mockApp);
      await server.setup(httpServer);

      expect(mockCreateServer).toHaveBeenCalledWith(
        expect.objectContaining({
          root: expect.stringContaining("src"),
        }),
      );
    });

    test("should throw error when no client directory found", async () => {
      mockExistsSync.mockReturnValue(false);

      const server = new ViteDevServer(mockApp);

      await expect(server.setup(httpServer)).rejects.toThrow(
        "Could not find client directory",
      );
    });
  });

  describe("close", () => {
    test("should close Vite server", async () => {
      const server = new ViteDevServer(mockApp);
      await server.setup(httpServer);

      await server.close();

      expect(mockViteClose).toHaveBeenCalled();
    });

    test("should handle close when vite not initialized", async () => {
      const server = new ViteDevServer(mockApp);

      await expect(server.close()).resolves.not.toThrow();
    });
  });
});
