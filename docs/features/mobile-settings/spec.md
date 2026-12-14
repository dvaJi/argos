# Mobile settings

## User need

The phone could chat with agents but not set them up: adding an API key, switching on a model,
installing an ACP agent, or adding an MCP server or a skill meant going back to the computer.
Servers without a screen have no desktop at all.

## Acceptance criteria

A **Settings** screen, opened from the gear on the Chats header, with one screen per area:

- **Providers:** on/off, API key, base URL, connection test, refreshing models, a switch per model,
  and adding or removing a provider of your own.
- **Argos agents:** list, create, on/off, delete; name, description, instructions, default model and
  which MCP servers they can use.
- **ACP agents:** the main switch; install, on/off, update, repair and uninstall from the registry;
  agents added by command.
- **MCP servers:** the main switch, a switch and status per server, its tools, restart, add (address
  or command) and remove.
- **Skills:** list, read, install from a link, remove.
- **Server:** version and update, runtimes (Node.js, uv, Python, …) and plugins.
- Links to the existing Automations, Notifications and Connection screens. Automations moved here
  from the Chats header to make room for the gear.

Rules for all of them:

- **Secrets are never shown.** An API key appears only as "saved", and is sent only when a new one is
  typed. Environment variables, headers, command arguments and address paths of MCP servers and
  command agents are left out.
- **Only the changed fields are sent**, so what the desktop set up and the phone doesn't show stays.
- **Adding an MCP server never replaces one** with the same name.
- **An agent with chats** is removed only after choosing where its chats go (another agent, or
  deleted). If they can't be counted, nothing is removed.
- **Slow work finishes.** Installs and server starts aren't cut off while the server is working.

## Out of scope

Set up on the computer: providers that sign in with an account or several credentials (Vertex,
Bedrock, GitHub Copilot), MCP servers that need OAuth, an agent's skills, tools, memory and
subagents, environment variables of ACP agents, hooks, and everything about the desktop itself
(display, shortcuts, local files).
