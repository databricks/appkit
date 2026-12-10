---
name: dev-playground
allowedOrigins:
  # ext-apps examples/basic-host's default port, for local MCP Apps testing.
  - http://localhost:8080
tools:
  - plugin:genie
queries: [apps_list, untagged_apps]
---

Tools for the AppKit dev playground workspace. Ask the demo Genie space data
questions, list Databricks Apps with their recent spend (`query.apps_list`),
find apps without cost tags (`query.untagged_apps`), check which user you
are calling as (`whoami`), and rank the busiest NYC taxi pickup zones
(`top_pickup_zones`, shown as a chart-and-table MCP App view).
