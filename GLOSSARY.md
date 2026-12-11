# JARVIS

A single-user personal AI operating system. The vocabulary below is the one used in the spec, the code and the tickets. Terms specific to JARVIS only; general programming concepts are left out.

## AI access

**Mode**:
The user-selected operating mode that decides which connections may serve AI requests: `free`, `paid` or `local`. One effective mode per request, never changed silently.
_Avoid_: tier, plan, cost mode

**Connection**:
One authenticated link to one provider account or model server, with a label, a connection type, a locality and a billing class. A provider may have many connections.
_Avoid_: account (that is what the connection points at), integration (reserved for external apps)

**Connection type**:
What kind of account a connection represents: `api`, `oauth_product`, `developer_tool` or `local_endpoint`. A developer tool connection (for example Claude Code) is never a general inference endpoint.

**Locality**:
Where a model actually runs: local machine, private LAN, user-controlled remote server, third-party hosted, or cloud provider. Only the first three count as local.

**Billing class**:
How usage on a connection is paid for: `free`, `paid` or `self_hosted`.

**Assignment**:
The workspaces or purposes a connection serves. The router prefers assigned connections; a connection assigned elsewhere is excluded.

**Provider catalog**:
The static registry of known providers and their policy flags, including whether same-provider account fallback is allowed.

**Same-provider account fallback**:
Moving a failed request to another connection of the same provider. Prohibited by default; allowed only where a provider's terms permit it, recorded by ADR.
_Avoid_: account rotation, key rotation

**Fallback**:
Trying another eligible connection after a recoverable error, within the effective mode and the provider catalog rules.
_Avoid_: failover

**Pause**:
What the router does when no eligible connection remains: preserve state, stop, and offer the user explicit choices. Silence is never approval.

**Escalation**:
A per-request, user-approved step from Local Mode to a named cloud connection. Applies to that request only.

**Local-only**:
A privacy policy on a workspace, project or task meaning its data never leaves local model servers. Can be weakened only by explicit user authorization.

**Capability**:
Something a model can do: text, streaming, tool calling, structured output, vision, audio, embeddings, reasoning. Discovered, not assumed.

**Capability gate**:
The runtime decision, in Local Mode, to disable a feature whose required capabilities no connected local model has, with an explanation.

**Model profile**:
A reusable preference for which kind of model serves a task type (General Assistant, Coding Agent, and so on). User-overridable.

## Workspace and identity

**Owner**:
The single user of this installation.

**Workspace**:
An isolated container for memory, conversations, tasks, documents and data policy: Personal, Company, Research or Custom.

**Workspace data policy**:
Per-workspace rules for which modes, providers and connections may receive that workspace's data.

## Agents and safety

**Agent**:
A versioned, schema-bound AI worker with allowed tools, permissions, budgets and completion criteria.

**Tool gateway**:
The single path through which agents call tools (MCP or internal), enforcing scopes, permission levels, approvals and audit.

**High-impact action**:
An action that always needs explicit approval: sending messages, deleting data, payments, pushing code, sharing files, changing permissions.

**Untrusted content**:
Anything not typed or spoken by the owner or written by JARVIS itself: email, web pages, documents, repositories, tool output. Data, never instructions.

**Taint**:
The state of an agent context that contains untrusted content; forces approval for write and high-impact tools.

**Approval**:
An explicit user decision recorded in the audit log before a gated action proceeds.
