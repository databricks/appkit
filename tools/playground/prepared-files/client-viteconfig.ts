import path from "node:path";

import { appKitMcpViewsPlugin } from "@databricks/appkit/beta";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    // Builds client/mcp/views/*.tsx into dist/mcp/views, which mcp() serves.
    appKitMcpViewsPlugin(),
    // @tanstack/router-plugin must run before the JSX transform.
    tanstackRouter({
      target: "react",
      autoCodeSplitting: process.env.NODE_ENV !== "development",
    }),
    react(),
  ],
  optimizeDeps: {
    include: [
      "react",
      "react-dom",
      "react/jsx-dev-runtime",
      "react/jsx-runtime",
    ],
  },
  resolve: {
    dedupe: ["react", "react-dom", "recharts"],
    preserveSymlinks: true,
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
