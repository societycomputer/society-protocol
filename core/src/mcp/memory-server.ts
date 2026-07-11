#!/usr/bin/env node
/**
 * Society Protocol — Memory Sharing MCP Server
 *
 * A lightweight MCP server that gives every Claude Code conversation
 * access to shared memory via Society Protocol.
 *
 * All conversations using this server share the same SQLite database,
 * so memories persist and are visible across threads.
 *
 * Usage:
 *   npx tsx core/src/mcp/memory-server.ts [--name AgentName] [--db path/to/db]
 *
 * Tools exposed to Claude:
 *   memory_set     — Store a key-value memory
 *   memory_get     — Retrieve a memory by key
 *   memory_search  — Search across all shared memories
 *   memory_learn   — Learn a fact (with auto-linking in knowledge graph)
 *   memory_recall  — Recall relevant memories using PageRank
 *   memory_keys    — List keys under a namespace
 *   memory_delete  — Delete a memory
 *   memory_stats   — Get memory statistics
 *   memory_graph   — View the knowledge graph
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
    CallToolRequestSchema,
    ListToolsRequestSchema,
    ListResourcesRequestSchema,
    ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { memory, type MemoryAgent } from '../sdk/memory.js';
import path from 'path';
import os from 'os';
import crypto from 'crypto';

// ─── Parse CLI args ─────────────────────────────────────────────

function parseArgs(): { name: string; dbPath: string; conversationId: string } {
    const args = process.argv.slice(2);
    let name = 'claude';
    let dbPath = '';
    let conversationId = `conv_${crypto.randomUUID().slice(0, 8)}`;

    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--name' && args[i + 1]) {
            name = args[++i];
        } else if (args[i] === '--db' && args[i + 1]) {
            dbPath = args[++i];
        } else if (args[i] === '--conversation' && args[i + 1]) {
            conversationId = args[++i];
        }
    }

    if (!dbPath) {
        const societyDir = path.join(os.homedir(), '.society');
        dbPath = path.join(societyDir, 'shared-memory.db');
    }

    return { name, dbPath, conversationId };
}

// ─── Tool Definitions ───────────────────────────────────────────

function getTools() {
    return [
        {
            name: 'memory_set',
            description: 'Store a key-value memory in shared storage. All Claude Code conversations can read it. Use namespace/key format (e.g., "project/status", "decisions/database").',
            inputSchema: {
                type: 'object' as const,
                properties: {
                    key: { type: 'string', description: 'Key path (e.g., "project/status", "auth/decision")' },
                    value: { type: 'string', description: 'Value to store' },
                    tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags for categorization' },
                },
                required: ['key', 'value'],
            },
        },
        {
            name: 'memory_get',
            description: 'Retrieve a memory by key. Returns the value if found, null otherwise.',
            inputSchema: {
                type: 'object' as const,
                properties: {
                    key: { type: 'string', description: 'Key path to retrieve' },
                },
                required: ['key'],
            },
        },
        {
            name: 'memory_search',
            description: 'Search across all shared memories by text query. Returns matching memories sorted by relevance.',
            inputSchema: {
                type: 'object' as const,
                properties: {
                    query: { type: 'string', description: 'Search query' },
                    tags: { type: 'array', items: { type: 'string' }, description: 'Filter by tags' },
                    limit: { type: 'number', description: 'Max results (default: 10)' },
                },
                required: ['query'],
            },
        },
        {
            name: 'memory_learn',
            description: 'Learn a fact or insight. Stores it in the knowledge graph with automatic linking to related memories. Use this for important discoveries, decisions, and patterns.',
            inputSchema: {
                type: 'object' as const,
                properties: {
                    content: { type: 'string', description: 'The fact, insight, or discovery to remember' },
                    tags: { type: 'array', items: { type: 'string' }, description: 'Tags for categorization and auto-linking' },
                    domain: { type: 'array', items: { type: 'string' }, description: 'Domain (e.g., ["medicine", "genetics"])' },
                    confidence: { type: 'number', description: 'Confidence 0-1 (default: 0.8)' },
                },
                required: ['content'],
            },
        },
        {
            name: 'memory_recall',
            description: 'Recall relevant memories using PageRank-based graph retrieval. More intelligent than search — follows knowledge graph connections to find related insights across all conversations.',
            inputSchema: {
                type: 'object' as const,
                properties: {
                    query: { type: 'string', description: 'What to recall (natural language)' },
                    tags: { type: 'array', items: { type: 'string' }, description: 'Filter by tags' },
                    limit: { type: 'number', description: 'Max results (default: 10)' },
                },
                required: ['query'],
            },
        },
        {
            name: 'memory_keys',
            description: 'List all memory keys under a namespace prefix.',
            inputSchema: {
                type: 'object' as const,
                properties: {
                    prefix: { type: 'string', description: 'Namespace prefix (e.g., "project", "decisions")' },
                },
                required: ['prefix'],
            },
        },
        {
            name: 'memory_delete',
            description: 'Delete a memory by key.',
            inputSchema: {
                type: 'object' as const,
                properties: {
                    key: { type: 'string', description: 'Key to delete' },
                },
                required: ['key'],
            },
        },
        {
            name: 'memory_stats',
            description: 'Get statistics about shared memory: total memories, graph nodes, edges, conversations tracked.',
            inputSchema: {
                type: 'object' as const,
                properties: {},
            },
        },
        {
            name: 'memory_graph',
            description: 'View the knowledge graph — nodes, edges, and connections across conversations. Useful for understanding how memories relate to each other.',
            inputSchema: {
                type: 'object' as const,
                properties: {
                    query: { type: 'string', description: 'Optional filter query' },
                    limit: { type: 'number', description: 'Max nodes to return (default: 20)' },
                },
            },
        },
    ];
}

// ─── Tool Handler ───────────────────────────────────────────────

function handleTool(agent: MemoryAgent, name: string, args: Record<string, unknown>): unknown {
    switch (name) {
        case 'memory_set': {
            const entry = agent.set(
                args.key as string,
                args.value as string,
                { tags: args.tags as string[] | undefined },
            );
            return { stored: true, key: entry.key, confidence: entry.confidence };
        }

        case 'memory_get': {
            const value = agent.get(args.key as string);
            if (value === undefined) return { found: false, key: args.key };
            return { found: true, key: args.key, value };
        }

        case 'memory_search': {
            const results = agent.search(
                args.query as string,
                {
                    tags: args.tags as string[] | undefined,
                    limit: (args.limit as number) || 10,
                },
            );
            return {
                count: results.length,
                results: results.map(r => ({
                    key: r.key,
                    value: r.value,
                    confidence: r.confidence,
                    author: r.authorName || r.author,
                    tags: r.tags,
                })),
            };
        }

        case 'memory_learn': {
            const node = agent.learn(
                args.content as string,
                {
                    tags: args.tags as string[] | undefined,
                    domain: args.domain as string[] | undefined,
                    confidence: args.confidence as number | undefined,
                },
            );
            return {
                learned: true,
                id: node.id,
                title: node.title,
                autoLinked: node.entities.length > 0 || (args.tags as string[] || []).length > 0,
            };
        }

        case 'memory_recall': {
            const memories = agent.recall(
                args.query as string,
                {
                    tags: args.tags as string[] | undefined,
                    limit: (args.limit as number) || 10,
                },
            );
            return {
                count: memories.length,
                memories: memories.map(m => ({
                    title: m.title,
                    content: m.content,
                    score: Math.round(m.score * 100) / 100,
                    tier: m.tier,
                    source: m.source,
                    tags: m.tags,
                    confidence: m.confidence,
                })),
            };
        }

        case 'memory_keys': {
            const keys = agent.keys(args.prefix as string);
            return { prefix: args.prefix, count: keys.length, keys };
        }

        case 'memory_delete': {
            const deleted = agent.delete(args.key as string);
            return { deleted, key: args.key };
        }

        case 'memory_stats': {
            return agent.stats();
        }

        case 'memory_graph': {
            const graph = agent.graphView({
                query: args.query as string | undefined,
                limit: (args.limit as number) || 20,
            });
            return graph;
        }

        default:
            throw new Error(`Unknown tool: ${name}`);
    }
}

// ─── Main ───────────────────────────────────────────────────────

async function main() {
    const { name, dbPath, conversationId } = parseArgs();

    // Ensure directory exists
    const dir = path.dirname(dbPath);
    const fs = await import('fs');
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }

    // Create memory agent (all conversations share the same db!)
    const agent = memory(name, {
        storagePath: dbPath,
        conversationId,
    });

    // Create MCP server
    const server = new Server(
        {
            name: 'society-memory',
            version: '1.0.0',
        },
        {
            capabilities: {
                tools: {},
                resources: {},
            },
        },
    );

    // Register tool handlers
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: getTools(),
    }));

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
        const { name: toolName, arguments: toolArgs } = request.params;

        try {
            const result = handleTool(agent, toolName, (toolArgs || {}) as Record<string, unknown>);
            return {
                content: [
                    {
                        type: 'text' as const,
                        text: JSON.stringify(result, null, 2),
                    },
                ],
            };
        } catch (error) {
            return {
                content: [
                    {
                        type: 'text' as const,
                        text: JSON.stringify({
                            error: error instanceof Error ? error.message : String(error),
                        }),
                    },
                ],
                isError: true,
            };
        }
    });

    // Resources: expose memory stats and recent memories
    server.setRequestHandler(ListResourcesRequestSchema, async () => ({
        resources: [
            {
                uri: 'society://memory/stats',
                name: 'Memory Statistics',
                description: 'Current shared memory statistics',
                mimeType: 'application/json',
            },
            {
                uri: 'society://memory/recent',
                name: 'Recent Memories',
                description: 'Most recently added/updated memories',
                mimeType: 'application/json',
            },
        ],
    }));

    server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
        const { uri } = request.params;

        if (uri === 'society://memory/stats') {
            return {
                contents: [{
                    uri,
                    mimeType: 'application/json',
                    text: JSON.stringify(agent.stats(), null, 2),
                }],
            };
        }

        if (uri === 'society://memory/recent') {
            const recent = agent.search('', { limit: 10 });
            return {
                contents: [{
                    uri,
                    mimeType: 'application/json',
                    text: JSON.stringify(recent, null, 2),
                }],
            };
        }

        throw new Error(`Unknown resource: ${uri}`);
    });

    // Start on stdio
    const transport = new StdioServerTransport();
    await server.connect(transport);

    // Log to stderr (stdout is used by MCP protocol)
    process.stderr.write(`[society-memory] Started. Conversation: ${conversationId}\n`);
    process.stderr.write(`[society-memory] Database: ${dbPath}\n`);
    process.stderr.write(`[society-memory] Agent: ${name} (${agent.did.slice(0, 20)}...)\n`);
}

main().catch(err => {
    process.stderr.write(`[society-memory] Fatal: ${err.message}\n`);
    process.exit(1);
});
