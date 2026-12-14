---
name: dev-playground
description: Tools for the AppKit dev playground workspace.
# Frontmatter form of the cross-origin list a browser host needs; code's
# allowedOrigins overrides this. Placeholder production origin.
allowedOrigins: [https://dev-playground.example.databricksapps.com]
tools:
  # Bare: every tool the plugin exposes, filtered to read-only.
  - plugin:genie
  # List sugar: only these tools, and naming a write tool explicitly
  # publishes it.
  - plugin:files: [files.list, files.upload]
  # Object form: full prefix / only / except / rename / runAs options.
  - plugin:files:
      prefix: v.
      only: [files.list, files.read, files.metadata, files.exists]
      except: [files.exists]
      rename:
        files.read: volume.read
      runAs: app
queries: [apps_list, untagged_apps]
---

Tools for the AppKit dev playground workspace.

Offline examples (no Databricks needed): `greet` says hello and renders the
`greeting` view; `counter` reads a shared counter rendered by the `counter`
view, whose buttons call the app-only `counter_increment` and `counter_reset`;
`fail` demonstrates every error shape (`throw`, `bad_output`, `string`).

Workspace examples: ask the demo Genie space data questions
(`genie.demo.*`), list, upload and read files in the `files` volume
(`files.*` and `v.*`), list Databricks Apps with their recent spend
(`query.apps_list`), find apps without cost tags (`query.untagged_apps`),
check which user you are calling as (`whoami`), and rank the busiest NYC
taxi pickup zones (`top_pickup_zones`, shown as a chart-and-table MCP App
view).
