---
name: dev-playground
description: Tools for the AppKit dev playground workspace.
# Frontmatter form of the cross-origin list a browser host needs; code's
# allowedOrigins overrides this. Placeholder: the reserved .example TLD
# never resolves, so put your App's own origin here.
allowedOrigins: [https://dev-playground.example]
tools:
  # Bare: every tool the plugin exposes, filtered to read-only.
  - plugin:genie
  # List sugar: only these tools. Naming a write tool (public_read.upload)
  # publishes it, but the volume's policy still decides: publicRead()
  # refuses every write, whoever calls, so only the list succeeds.
  - plugin:files: [public_read.list, public_read.upload]
  # Object form: prefix, only, except (wins over only), rename and runAs.
  # runAs: user (the default) calls as the caller. runAs: app calls as the
  # App instead: only for tools whose data every caller may see and that
  # keep no per-caller state, so not Genie, where any caller holding a
  # conversation ID could read or continue that conversation.
  - plugin:genie:
      prefix: taxi.
      only: [demo.sendMessage, demo.getConversation, agent.sendMessage]
      except: [agent.sendMessage]
      rename:
        demo.sendMessage: taxi.ask
      runAs: user
queries: [apps_list, untagged_apps]
---

Tools for the AppKit dev playground workspace.

Examples that make no Databricks calls: `greet` says hello and renders the
`greeting` view; `counter` reads a shared counter rendered by the `counter`
view, whose buttons call the app-only `counter_increment` and `counter_reset`;
`fail` demonstrates every error shape (`throw`, `bad_output`, `string`).

Workspace examples: ask the demo Genie space data questions
(`genie.demo.*`), list files in the `public_read` volume
(`files.public_read.list`; `files.public_read.upload` is published, and the
volume's read-only policy refuses it), ask
the same demo space under the object form's names (`taxi.*`), list
Databricks Apps with their recent spend
(`query.apps_list`), find apps without cost tags (`query.untagged_apps`),
check which user you are calling as (`whoami`), and rank the busiest NYC
taxi pickup zones (`top_pickup_zones`, shown as a chart-and-table MCP App
view).
