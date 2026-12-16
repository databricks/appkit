import path from "node:path";

import { appKitMcpViewsPlugin } from "@databricks/appkit/beta";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    // Builds each view in client/mcp/views/<name>.tsx to dist/mcp/views/<name>.html.
    appKitMcpViewsPlugin(),
    // @tanstack/router-plugin must run before the JSX transform.
    tanstackRouter({
      target: "react",
      autoCodeSplitting: process.env.NODE_ENV !== "development",
    }),
    react(),
  ],
  server: {
    hmr: {
      port: 24679,
    },
  },
  optimizeDeps: {
    include: [
      "react",
      "react-dom",
      "react/jsx-dev-runtime",
      "react/jsx-runtime",
    ],
    exclude: ["@databricks/appkit-ui", "@databricks/appkit"],
  },
  resolve: {
    dedupe: ["react", "react-dom", "recharts"],
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
      "@databricks/appkit-ui": path.resolve(
        import.meta.dirname,
        "../../../packages/appkit-ui/dist",
      ),
    },
  },
});
