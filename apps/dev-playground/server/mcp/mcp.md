---
name: dev-playground
description: Tools for the AppKit dev playground workspace.
# Frontmatter form of the cross-origin list a browser host needs; code's
# allowedOrigins overrides this. Placeholder production origin.
allowedOrigins: [https://dev-playground.example.databricksapps.com]
tools:
  # Bare: every tool the plugin exposes, filtered to read-only.
  - plugin:genie
  # List sugar: only these tools. Naming a write tool (obo_demo.upload)
  # publishes it; the obo_demo volume's policy refuses the App's own
  # identity, so it runs only with a signed-in caller's token.
  - plugin:files: [obo_demo.list, obo_demo.upload]
  # Object form: prefix, only, except (wins over only), rename and runAs.
  # runAs: app asks the demo space with the App's access, so callers need
  # none of their own; keep it to data every caller may see (here, the NYC
  # taxi sample).
  - plugin:genie:
      prefix: taxi.
      only: [demo.sendMessage, demo.getConversation, agent.sendMessage]
      except: [agent.sendMessage]
      rename:
        demo.sendMessage: taxi.ask
      runAs: app
queries: [apps_list, untagged_apps]
---

Tools for the AppKit dev playground workspace.

Examples that make no Databricks calls: `greet` says hello and renders the
`greeting` view; `counter` reads a shared counter rendered by the `counter`
view, whose buttons call the app-only `counter_increment` and `counter_reset`;
`fail` demonstrates every error shape (`throw`, `bad_output`, `string`).

Workspace examples: ask the demo Genie space data questions
(`genie.demo.*`), list and upload files in the `obo_demo` volume as
yourself (`files.obo_demo.*`; its policy refuses the App's identity), ask
the demo space about the NYC taxi sample as the App (`taxi.*`), list
Databricks Apps with their recent spend
(`query.apps_list`), find apps without cost tags (`query.untagged_apps`),
check which user you are calling as (`whoami`), and rank the busiest NYC
taxi pickup zones (`top_pickup_zones`, shown as a chart-and-table MCP App
view).
