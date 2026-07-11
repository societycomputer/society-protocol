/**
 * Society Protocol — Simple Memory Sharing SDK
 *
 * The simplest possible API for sharing memory between agents.
 * Designed for the use case: "I want all my Claude Code conversations
 * to share context with each other."
 *
 * Usage:
 *
 *   import { memory } from 'society-protocol/memory'
 *
 *   // Connect (auto-discovers peers on local network)
 *   const mem = await memory('my-agent')
 *
 *   // Store something
 *   mem.set('project/status', 'Migrating auth to OAuth2')
 *
 *   // Read it from any other agent
 *   const status = mem.get('project/status')
 *
 *   // Search across all shared memory
 *   const results = mem.search('OAuth migration')
 *
 *   // Subscribe to changes
 *   mem.on('project/*', (key, value) => {
 *       console.log(`${key} changed: ${value}`)
 *   })
 *
 *   // Share what you learned (auto-links to related memories)
 *   mem.learn('OAuth2 requires PKCE for SPAs', {
 *       tags: ['auth', 'security'],
 *       confidence: 0.95,
 *   })
 *
 *   // Recall across conversations
 *   const insights = mem.recall('what do we know about auth?')
 *
 *   // See the knowledge graph
 *   const graph = mem.graph()
 *
 * That's it. P2P sync, CRDT merge, graph linking, persistence —
 * all happens automatically under the hood.
 */

import { EventEmitter } from 'events';
import { generateIdentity, restoreIdentity, type Identity } from '../identity.js';
import { Storage } from '../storage.js';
import { MemoryGraph, type MemoryNode, type MemoryEdge, type GraphQueryResult, type MemoryTier } from '../memory-graph.js';
import { SharedMemoryNetwork, type SharedMemory, type MemoryQueryResult } from '../shared-memory.js';

// ─── Types ───────────────────────────────────────────────────────

export interface MemoryAgentConfig {
    /** Storage path (default: ~/.society/memory-{name}.db) */
    storagePath?: string;
    /** Conversation ID for provenance tracking */
    conversationId?: string;
    /** Parent conversation (for continuations) */
    parentConversationId?: string;
    /** Default namespace prefix (default: agent name) */
    namespace?: string;
}

export interface LearnOptions {
    tags?: string[];
    domain?: string[];
    confidence?: number;
    /** Link to a specific conversation */
    conversationId?: string;
}

export interface RecallOptions {
    /** Filter by tags */
    tags?: string[];
    /** Filter by domain */
    domain?: string[];
    /** Filter by memory tier */
    tier?: MemoryTier | MemoryTier[];
    /** Minimum confidence */
    minConfidence?: number;
    /** Max results (default: 10) */
    limit?: number;
    /** Sort by: 'relevance' | 'recency' | 'confidence' */
    sortBy?: 'relevance' | 'recency' | 'confidence';
}

export interface MemoryEntry {
    key: string;
    value: string;
    confidence: number;
    author: string;
    authorName?: string;
    tags: string[];
    updatedAt: number;
    /** Related memories (auto-linked) */
    related: Array<{ key: string; value: string; relation: string }>;
}

export interface GraphView {
    nodes: Array<{
        id: string;
        title: string;
        summary: string;
        tier: string;
        source: string;
        confidence: number;
        connections: number;
    }>;
    edges: Array<{
        from: string;
        to: string;
        type: string;
        weight: number;
    }>;
    stats: {
        totalNodes: number;
        totalEdges: number;
        tiers: Record<string, number>;
        sources: Record<string, number>;
    };
}

// ─── MemoryAgent ─────────────────────────────────────────────────

/**
 * A simple memory-sharing agent.
 * Wraps MemoryGraph + SharedMemoryNetwork into a minimal API.
 */
export class MemoryAgent extends EventEmitter {
    readonly name: string;
    readonly did: string;
    private identity: Identity;
    private storage: Storage;
    private graph: MemoryGraph;
    private shared: SharedMemoryNetwork;
    private namespace: string;
    private conversationId?: string;

    constructor(
        name: string,
        identity: Identity,
        storage: Storage,
        config?: MemoryAgentConfig,
    ) {
        super();
        this.name = name;
        this.identity = identity;
        this.did = identity.did;
        this.storage = storage;
        this.namespace = config?.namespace || name.toLowerCase().replace(/\s+/g, '-');
        this.conversationId = config?.conversationId;

        // Initialize engines
        this.graph = new MemoryGraph(storage, identity);
        this.shared = new SharedMemoryNetwork(storage, identity);

        // Start conversation tracking if conversationId provided
        if (config?.conversationId) {
            this.graph.startConversation({
                id: config.conversationId,
                summary: `${name} session`,
                parentConversationId: config.parentConversationId,
                topics: [],
            });
        }

        // Forward events
        this.graph.on('node:created', (node: MemoryNode) => {
            this.emit('learned', { title: node.title, content: node.content });
        });
    }

    // ─── Core: Key-Value Memory ─────────────────────────────────

    /**
     * Set a key-value memory. Simple as Redis, but P2P and persistent.
     *
     *   mem.set('project/status', 'Building auth module')
     *   mem.set('decision/db', 'Using PostgreSQL for prod', { tags: ['architecture'] })
     */
    set(key: string, value: string, options?: LearnOptions): MemoryEntry {
        const ns = key.includes('/') ? key.split('/').slice(0, -1).join('/') : this.namespace;
        const k = key.includes('/') ? key.split('/').pop()! : key;

        const mem = this.shared.put(ns, k, value, {
            tags: options?.tags,
            domain: options?.domain,
            confidence: options?.confidence,
            authorName: this.name,
        });

        // Also add to graph for cross-conversation linking
        this.graph.addNode({
            title: k,
            content: value,
            source: 'shared',
            sourceId: mem.id,
            tags: options?.tags || [],
            domain: options?.domain || [],
            confidence: options?.confidence,
            conversationId: options?.conversationId || this.conversationId,
        });

        return this.toEntry(mem);
    }

    /**
     * Get a memory by key.
     *
     *   const status = mem.get('project/status')
     *   // → 'Building auth module'
     */
    get(key: string): string | undefined {
        const ns = key.includes('/') ? key.split('/').slice(0, -1).join('/') : this.namespace;
        const k = key.includes('/') ? key.split('/').pop()! : key;

        const results = this.shared.getByNamespace(ns, k);
        return results.length > 0 ? results[0].value : undefined;
    }

    /**
     * Check if a key exists.
     */
    has(key: string): boolean {
        return this.get(key) !== undefined;
    }

    /**
     * Delete a memory by key.
     */
    delete(key: string): boolean {
        const ns = key.includes('/') ? key.split('/').slice(0, -1).join('/') : this.namespace;
        const k = key.includes('/') ? key.split('/').pop()! : key;

        const results = this.shared.getByNamespace(ns, k);
        if (results.length === 0) return false;

        return this.shared.remove(results[0].id);
    }

    /**
     * List all keys under a namespace prefix.
     *
     *   mem.keys('project')
     *   // → ['project/status', 'project/stack', 'project/deadline']
     */
    keys(prefix?: string): string[] {
        const ns = prefix || this.namespace;
        const memories = this.shared.list(ns);
        return memories.map(m => `${m.namespace}/${m.key}`);
    }

    // ─── Smart: Learn & Recall ──────────────────────────────────

    /**
     * Learn something — stores it as a graph node with auto-linking.
     * Like `set`, but creates richer connections in the knowledge graph.
     *
     *   mem.learn('PKCE is required for OAuth2 in SPAs', {
     *       tags: ['auth', 'security', 'spa'],
     *       confidence: 0.95,
     *   })
     */
    learn(content: string, options?: LearnOptions): MemoryNode {
        const title = content.length > 80 ? content.slice(0, 80) + '...' : content;

        return this.graph.addNode({
            title,
            content,
            tier: 'working',
            tags: options?.tags || [],
            domain: options?.domain || [],
            confidence: options?.confidence,
            conversationId: options?.conversationId || this.conversationId,
            authorName: this.name,
        });
    }

    /**
     * Recall memories relevant to a query.
     * Uses PageRank + text similarity across the full knowledge graph.
     *
     *   const insights = mem.recall('authentication best practices')
     *   for (const m of insights) {
     *       console.log(`${m.title} (${m.score.toFixed(2)})`)
     *   }
     */
    recall(query: string, options?: RecallOptions): Array<MemoryNode & { score: number }> {
        const result = this.graph.query({
            query,
            tier: options?.tier,
            tags: options?.tags,
            domain: options?.domain,
            minConfidence: options?.minConfidence,
            limit: options?.limit || 10,
            sortBy: options?.sortBy === 'relevance' ? 'pagerank'
                : options?.sortBy === 'recency' ? 'recency'
                : options?.sortBy === 'confidence' ? 'confidence'
                : 'pagerank',
        });

        return result.nodes;
    }

    /**
     * Search shared memory (flat key-value search).
     *
     *   const results = mem.search('OAuth migration')
     */
    search(query: string, options?: { tags?: string[]; limit?: number }): MemoryEntry[] {
        const result = this.shared.search({
            query,
            tags: options?.tags,
            limit: options?.limit || 20,
        });

        return result.memories.map(m => this.toEntry(m));
    }

    // ─── Subscriptions ──────────────────────────────────────────

    /**
     * Subscribe to memory changes matching a pattern.
     * Uses EventEmitter pattern — just like Node.js events.
     *
     *   mem.on('project/*', (key, value, author) => {
     *       console.log(`${author} updated ${key}: ${value}`)
     *   })
     */
    watch(pattern: string, callback: (key: string, value: string, author: string) => void): () => void {
        const sub = this.shared.subscribe(pattern);

        const handler = (event: { memory: SharedMemory; action: string }) => {
            callback(
                `${event.memory.namespace}/${event.memory.key}`,
                event.memory.value,
                event.memory.authorName || event.memory.author,
            );
        };

        this.shared.on(sub.eventName, handler);

        // Return unsubscribe function
        return () => {
            this.shared.unsubscribe(sub.id);
            this.shared.off(sub.eventName, handler);
        };
    }

    // ─── Graph Visualization ────────────────────────────────────

    /**
     * Get a simplified view of the knowledge graph.
     *
     *   const g = mem.graph()
     *   console.log(`${g.stats.totalNodes} memories, ${g.stats.totalEdges} connections`)
     */
    graphView(options?: { query?: string; limit?: number }): GraphView {
        const result = this.graph.query({
            query: options?.query,
            limit: options?.limit || 50,
        });

        const stats = this.graph.getStats();

        return {
            nodes: result.nodes.map(n => ({
                id: n.id,
                title: n.title,
                summary: n.summary,
                tier: n.tier,
                source: n.source,
                confidence: n.confidence,
                connections: this.graph.getEdges(n.id).length,
            })),
            edges: result.edges.map(e => ({
                from: e.sourceId,
                to: e.targetId,
                type: e.type,
                weight: e.weight,
            })),
            stats: {
                totalNodes: stats.activeNodes,
                totalEdges: stats.activeEdges,
                tiers: stats.tierCounts,
                sources: stats.sourceCounts,
            },
        };
    }

    // ─── Conversation Lifecycle ─────────────────────────────────

    /**
     * End the current conversation. Promotes working memory to episodic.
     *
     *   mem.endConversation('Completed OAuth2 migration research')
     */
    endConversation(summary?: string): void {
        if (!this.conversationId) return;

        this.graph.endConversation(this.conversationId, summary);
        this.graph.promoteToEpisodic(this.conversationId);
    }

    /**
     * Run sleep-time consolidation.
     * Compresses old episodic memories into semantic knowledge.
     *
     *   mem.consolidate()
     */
    consolidate(): { consolidated: number; created: number } {
        const result = this.graph.consolidateToSemantic();
        return {
            consolidated: result.consolidated.length,
            created: result.created.length,
        };
    }

    // ─── P2P Sync ───────────────────────────────────────────────

    /**
     * Create a sync package to send to another agent.
     *
     *   const data = mem.export()
     *   // Send `data` to another agent via any channel
     *   otherAgent.import(data)
     */
    export(since = 0): Uint8Array {
        const graphDelta = this.graph.createSyncDelta(since);
        const sharedDelta = this.shared.createSyncDelta(since);

        return new TextEncoder().encode(JSON.stringify({
            graph: graphDelta,
            shared: sharedDelta,
        }));
    }

    /**
     * Import a sync package from another agent.
     */
    import(data: Uint8Array): { nodes: number; memories: number } {
        const parsed = JSON.parse(new TextDecoder().decode(data));

        const graphResult = this.graph.applySyncDelta(parsed.graph);
        const sharedResult = this.shared.applySyncDelta(parsed.shared);

        return {
            nodes: graphResult.mergedNodes,
            memories: sharedResult.merged,
        };
    }

    // ─── Stats ──────────────────────────────────────────────────

    /**
     * Quick stats about this agent's memory.
     */
    stats(): {
        memories: number;
        graphNodes: number;
        graphEdges: number;
        conversations: number;
    } {
        const sharedStats = this.shared.getStats();
        const graphStats = this.graph.getStats();

        return {
            memories: sharedStats.activeMemories,
            graphNodes: graphStats.activeNodes,
            graphEdges: graphStats.activeEdges,
            conversations: graphStats.conversations,
        };
    }

    // ─── Internal ───────────────────────────────────────────────

    /** Access the underlying MemoryGraph (for advanced use) */
    get _graph(): MemoryGraph { return this.graph; }

    /** Access the underlying SharedMemoryNetwork (for advanced use) */
    get _shared(): SharedMemoryNetwork { return this.shared; }

    private toEntry(mem: SharedMemory): MemoryEntry {
        return {
            key: `${mem.namespace}/${mem.key}`,
            value: mem.value,
            confidence: mem.confidence,
            author: mem.author,
            authorName: mem.authorName,
            tags: mem.tags,
            updatedAt: mem.updatedAt,
            related: [], // Populated on demand
        };
    }
}

// ─── Factory Function ───────────────────────────────────────────

/**
 * Create a memory-sharing agent in one line.
 *
 *   const mem = memory('my-agent')
 *   mem.set('status', 'working on auth')
 *
 * With conversation tracking:
 *
 *   const mem = memory('my-agent', {
 *       conversationId: 'conv_abc123',
 *       parentConversationId: 'conv_previous',
 *   })
 */
export function memory(name: string, config?: MemoryAgentConfig): MemoryAgent {
    // Initialize storage
    const storagePath = config?.storagePath;
    const storage = new Storage(storagePath ? { dbPath: storagePath } : undefined);

    // Initialize or restore identity
    const existing = storage.getIdentity();
    let identity: Identity;

    if (existing) {
        identity = restoreIdentity(existing.private_key_hex, name);
    } else {
        identity = generateIdentity(name);
        storage.saveIdentity(
            identity.did,
            Buffer.from(identity.privateKey).toString('hex'),
            Buffer.from(identity.publicKey).toString('hex'),
            name,
        );
    }

    return new MemoryAgent(name, identity, storage, config);
}
