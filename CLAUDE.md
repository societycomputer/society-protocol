# Society Protocol

## Shared Memory (society-memory MCP server)

This project has a shared memory system powered by Society Protocol. All conversations share the same memory database (`~/.society/shared-memory.db`).

### Automatic behavior — do this without being asked:

1. **At conversation start**: Call `memory_recall` with keywords related to what the user is asking about. Use the results as context. If the user mentions a topic, recall it first before answering.

2. **When you learn something important**: Call `memory_learn` to save discoveries, decisions, architecture insights, bug fixes, and anything a future conversation would benefit from knowing. Include relevant `tags` and `domain` for auto-linking.

3. **When the user makes a decision**: Call `memory_set` with a clear key like `decisions/auth-strategy` or `project/stack` so it's easy to look up later.

4. **When the user asks "what do we know about X"**: Call `memory_recall` with their query.

5. **At conversation end** (if significant work was done): Call `memory_learn` with a summary of what was accomplished.

### Tools available:

- `memory_set(key, value, tags?)` — Store key-value (like `project/status`)
- `memory_get(key)` — Retrieve by key
- `memory_search(query)` — Full-text search
- `memory_learn(content, tags?, domain?, confidence?)` — Learn a fact with auto-linking in knowledge graph
- `memory_recall(query, tags?, limit?)` — Intelligent recall using PageRank across all conversations
- `memory_keys(prefix)` — List keys under namespace
- `memory_stats()` — Memory statistics
- `memory_graph(query?, limit?)` — View knowledge graph

### Key namespaces:

- `project/*` — Project-level info (name, stack, status)
- `decisions/*` — Architecture and tech decisions
- `society/*` — Info about Society Protocol itself
- `bugs/*` — Known bugs and fixes
- `research/*` — Research findings

## Project Structure

- `core/` — TypeScript core (engines, SDK, P2P, storage)
- `core/src/sdk/memory.ts` — Simple memory sharing SDK
- `core/src/memory-graph.ts` — Cross-conversation unified memory graph
- `core/src/shared-memory.ts` — SharedMemoryNetwork engine
- `core/src/mcp/memory-server.ts` — MCP server for Claude Code
- `docs/` — Astro documentation site
- `dashboard/` — RarasNet monitoring dashboard
- `paper/` — Academic paper

## Build & Test

```bash
cd core
npx tsc --noEmit    # Type-check
npx vitest run      # All tests (488 passing)
```
