/**
 * Society Protocol — Memory Graph v1.0
 *
 * Unified cross-conversation memory graph that bridges all memory layers
 * (Persona Vault, Knowledge Pool, Shared Memory Network) into a single
 * queryable graph with semantic linking, temporal awareness, and
 * automatic consolidation.
 *
 * Inspired by:
 * - MAGMA (arXiv:2601.03236) — Multi-graph decomposition: semantic, temporal, causal, entity
 * - Zep/Graphiti (arXiv:2501.13956) — Temporal knowledge graph with valid-time intervals
 * - A-MEM (arXiv:2502.12110) — Zettelkasten self-organizing memory
 * - Sleep-time Compute (arXiv:2504.13171) — Async consolidation during idle
 * - HippoRAG 2 (arXiv:2502.14802) — Personalized PageRank for KG traversal
 * - CoALA taxonomy — Working → Episodic → Semantic → Procedural memory tiers
 * - Mem0 (arXiv:2504.19413) — Dual-store: vector + graph for agent memory
 *
 * Key innovations:
 * 1. Unified graph over all 3 memory layers (cross-layer edges)
 * 2. Conversation provenance tracking (episodic → semantic distillation)
 * 3. Temporal decay + consolidation (working → short-term → long-term)
 * 4. MAGMA multi-graph: semantic, temporal, causal subgraphs in one structure
 * 5. Personalized PageRank retrieval (HippoRAG 2-inspired)
 * 6. Cross-conversation linking (A-MEM Zettelkasten auto-link)
 * 7. P2P sync via CRDT (inherits from SharedMemoryNetwork)
 */

import { EventEmitter } from 'events';
import { ulid } from 'ulid';
import type { Storage } from './storage.js';
import type { Identity } from './identity.js';
import {
    type HybridLogicalClock,
    tickHLC,
    receiveHLC,
    compareHLC,
    mergeVectorClocks,
    compareVectorClocks,
} from './knowledge.js';

// ─── Types ───────────────────────────────────────────────────────

/** Memory tier following CoALA taxonomy */
export type MemoryTier = 'working' | 'episodic' | 'semantic' | 'procedural';

/** Source layer the memory originated from */
export type MemorySource = 'persona' | 'knowledge' | 'shared' | 'graph';

/** Edge relationship types across the multi-graph (MAGMA-inspired) */
export type GraphEdgeType =
    // Semantic edges
    | 'related_to'
    | 'part_of'
    | 'extends'
    | 'contradicts'
    | 'supports'
    | 'derived_from'
    | 'summarizes'
    // Temporal edges
    | 'preceded_by'
    | 'followed_by'
    | 'concurrent_with'
    | 'supersedes'
    // Causal edges
    | 'caused_by'
    | 'led_to'
    | 'enabled'
    | 'blocked'
    // Entity edges
    | 'mentions'
    | 'authored_by'
    | 'attested_by'
    // Cross-conversation edges
    | 'continued_from'
    | 'revisited_in'
    | 'consolidated_from';

/** A node in the unified memory graph */
export interface MemoryNode {
    id: string;
    /** Human-readable title */
    title: string;
    /** Full content */
    content: string;
    /** Brief summary for index/search */
    summary: string;
    /** CoALA memory tier */
    tier: MemoryTier;
    /** Which layer originated this node */
    source: MemorySource;
    /** Reference ID in source layer (persona node id, knowledge card id, shared memory id) */
    sourceId?: string;
    /** Conversation ID that created this node */
    conversationId?: string;
    /** Agent/user who created this */
    author: string;
    /** Author display name */
    authorName?: string;
    /** Tags for categorization */
    tags: string[];
    /** Domain classification */
    domain: string[];
    /** Entities mentioned (auto-extracted) */
    entities: string[];
    /** Confidence score 0-1 */
    confidence: number;
    /** Access count (for PageRank boosting) */
    accessCount: number;
    /** Consolidation count: how many times distilled */
    consolidationCount: number;
    /** CRDT metadata */
    crdt: {
        hlc: HybridLogicalClock;
        vectorClock: Record<string, number>;
        tombstone: boolean;
    };
    /** Timestamps */
    createdAt: number;
    updatedAt: number;
    /** Last time this node was accessed in a query */
    lastAccessedAt: number;
    /** Valid-time interval (Zep-inspired): when this fact was/is true */
    validFrom?: number;
    validTo?: number;
}

/** An edge in the multi-graph */
export interface MemoryEdge {
    id: string;
    sourceId: string;
    targetId: string;
    /** Edge type (from MAGMA multi-graph) */
    type: GraphEdgeType;
    /** Edge weight 0-1 */
    weight: number;
    /** Which subgraph: semantic, temporal, causal, entity */
    subgraph: 'semantic' | 'temporal' | 'causal' | 'entity';
    /** Optional evidence/context for this edge */
    evidence?: string;
    /** CRDT metadata */
    crdt: {
        hlc: HybridLogicalClock;
        vectorClock: Record<string, number>;
        tombstone: boolean;
    };
    createdAt: number;
    updatedAt: number;
}

/** Conversation record for provenance tracking */
export interface ConversationRecord {
    id: string;
    /** Short summary of conversation */
    summary: string;
    /** Agent participants */
    participants: string[];
    /** Node IDs produced during this conversation */
    nodeIds: string[];
    /** Start/end time */
    startedAt: number;
    endedAt?: number;
    /** Parent conversation (if continuation) */
    parentConversationId?: string;
    /** Tags/topics discussed */
    topics: string[];
}

/** Query for graph-based memory retrieval */
export interface GraphQuery {
    /** Natural language query */
    query?: string;
    /** Start from specific node IDs (seed nodes for PageRank) */
    seedNodes?: string[];
    /** Filter by tier */
    tier?: MemoryTier | MemoryTier[];
    /** Filter by source layer */
    source?: MemorySource | MemorySource[];
    /** Filter by conversation */
    conversationId?: string;
    /** Filter by tags */
    tags?: string[];
    /** Filter by domain */
    domain?: string[];
    /** Filter by entity mentions */
    entities?: string[];
    /** Minimum confidence */
    minConfidence?: number;
    /** Maximum graph traversal depth */
    maxDepth?: number;
    /** Include edges of these types only */
    edgeTypes?: GraphEdgeType[];
    /** Limit results */
    limit?: number;
    /** Sort strategy */
    sortBy?: 'pagerank' | 'recency' | 'confidence' | 'access_count';
}

/** Result of a graph query */
export interface GraphQueryResult {
    nodes: Array<MemoryNode & { score: number }>;
    edges: MemoryEdge[];
    /** Subgraph statistics */
    stats: {
        totalNodes: number;
        totalEdges: number;
        avgConfidence: number;
        tiersFound: MemoryTier[];
        sourcesFound: MemorySource[];
    };
}

/** Delta for P2P sync */
export interface MemoryGraphDelta {
    deltaId: string;
    fromDid: string;
    nodes: MemoryNode[];
    edges: MemoryEdge[];
    conversations: ConversationRecord[];
    timestamp: number;
}

/** Configuration */
export interface MemoryGraphConfig {
    /** PageRank damping factor (default: 0.85) */
    dampingFactor?: number;
    /** PageRank iterations (default: 20) */
    pageRankIterations?: number;
    /** Temporal decay rate per day for working memory (default: 0.1) */
    workingMemoryDecay?: number;
    /** Hours before working memory is promoted to episodic (default: 24) */
    workingToEpisodicHours?: number;
    /** Days before episodic memory is eligible for semantic consolidation (default: 7) */
    episodicToSemanticDays?: number;
    /** Minimum access count to keep during consolidation (default: 2) */
    minAccessForRetention?: number;
    /** Auto-link similarity threshold 0-1 (default: 0.3) */
    autoLinkThreshold?: number;
    /** Max edges per node (default: 50) */
    maxEdgesPerNode?: number;
}

// ─── Engine ──────────────────────────────────────────────────────

const DEFAULT_CONFIG: Required<MemoryGraphConfig> = {
    dampingFactor: 0.85,
    pageRankIterations: 20,
    workingMemoryDecay: 0.1,
    workingToEpisodicHours: 24,
    episodicToSemanticDays: 7,
    minAccessForRetention: 2,
    autoLinkThreshold: 0.3,
    maxEdgesPerNode: 50,
};

export class MemoryGraph extends EventEmitter {
    private nodes = new Map<string, MemoryNode>();
    private edges = new Map<string, MemoryEdge>();
    private conversations = new Map<string, ConversationRecord>();

    // Indexes
    private adjacency = new Map<string, Set<string>>(); // nodeId → Set<edgeId>
    private reverseAdj = new Map<string, Set<string>>(); // nodeId → Set<edgeId> (incoming)
    private tierIndex = new Map<MemoryTier, Set<string>>();
    private sourceIndex = new Map<MemorySource, Set<string>>();
    private entityIndex = new Map<string, Set<string>>(); // entity → Set<nodeId>
    private tagIndex = new Map<string, Set<string>>();
    private conversationIndex = new Map<string, Set<string>>(); // convId → Set<nodeId>
    private sourceIdIndex = new Map<string, string>(); // sourceLayerId → graphNodeId

    private config: Required<MemoryGraphConfig>;

    constructor(
        private storage: Storage,
        private identity: Identity,
        config?: MemoryGraphConfig,
    ) {
        super();
        this.config = { ...DEFAULT_CONFIG, ...config };
        this.loadFromStorage();
    }

    // ─── Node Operations ────────────────────────────────────────────

    /**
     * Add a memory node to the graph.
     * Automatically extracts entities and creates auto-links (A-MEM Zettelkasten style).
     */
    addNode(input: {
        title: string;
        content: string;
        summary?: string;
        tier?: MemoryTier;
        source?: MemorySource;
        sourceId?: string;
        conversationId?: string;
        tags?: string[];
        domain?: string[];
        entities?: string[];
        confidence?: number;
        validFrom?: number;
        validTo?: number;
        authorName?: string;
    }): MemoryNode {
        const id = `mgn_${ulid()}`;
        const now = Date.now();

        const entities = input.entities || this.extractEntities(input.content);

        const node: MemoryNode = {
            id,
            title: input.title,
            content: input.content,
            summary: input.summary || input.content.slice(0, 200),
            tier: input.tier || 'working',
            source: input.source || 'graph',
            sourceId: input.sourceId,
            conversationId: input.conversationId,
            author: this.identity.did,
            authorName: input.authorName || this.identity.displayName,
            tags: input.tags || [],
            domain: input.domain || [],
            entities,
            confidence: input.confidence ?? 0.8,
            accessCount: 0,
            consolidationCount: 0,
            crdt: {
                hlc: { wallTime: now, logical: 0, nodeId: this.identity.did },
                vectorClock: { [this.identity.did]: 1 },
                tombstone: false,
            },
            createdAt: now,
            updatedAt: now,
            lastAccessedAt: now,
            validFrom: input.validFrom,
            validTo: input.validTo,
        };

        this.nodes.set(id, node);
        this.indexNode(node);
        this.persistNode(node);

        // Track conversation provenance
        if (input.conversationId) {
            this.addToConversation(input.conversationId, id);
        }

        // A-MEM: auto-link to related existing nodes
        this.autoLink(node);

        this.emit('node:created', node);
        return node;
    }

    /**
     * Get a node by ID. Increments access count.
     */
    getNode(id: string, trackAccess = true): MemoryNode | undefined {
        const node = this.nodes.get(id);
        if (!node || node.crdt.tombstone) return undefined;
        if (node.validTo && node.validTo < Date.now()) return undefined;

        if (trackAccess) {
            node.accessCount++;
            node.lastAccessedAt = Date.now();
        }

        return node;
    }

    /**
     * Update a node.
     */
    updateNode(id: string, patch: Partial<Pick<MemoryNode, 'title' | 'content' | 'summary' | 'tags' | 'domain' | 'entities' | 'confidence' | 'tier' | 'validTo'>>): MemoryNode | null {
        const node = this.nodes.get(id);
        if (!node || node.crdt.tombstone) return null;

        // Remove from indexes before update
        this.removeNodeFromIndexes(node);

        if (patch.title !== undefined) node.title = patch.title;
        if (patch.content !== undefined) node.content = patch.content;
        if (patch.summary !== undefined) node.summary = patch.summary;
        if (patch.tags !== undefined) node.tags = patch.tags;
        if (patch.domain !== undefined) node.domain = patch.domain;
        if (patch.entities !== undefined) node.entities = patch.entities;
        if (patch.confidence !== undefined) node.confidence = Math.max(0, Math.min(1, patch.confidence));
        if (patch.tier !== undefined) node.tier = patch.tier;
        if (patch.validTo !== undefined) node.validTo = patch.validTo;

        node.updatedAt = Date.now();
        node.crdt.hlc = tickHLC(node.crdt.hlc);
        node.crdt.vectorClock[this.identity.did] =
            (node.crdt.vectorClock[this.identity.did] || 0) + 1;

        // Re-index
        this.indexNode(node);
        this.persistNode(node);
        this.emit('node:updated', node);

        return node;
    }

    /**
     * Soft-delete a node (tombstone).
     */
    removeNode(id: string): boolean {
        const node = this.nodes.get(id);
        if (!node) return false;

        node.crdt.tombstone = true;
        node.updatedAt = Date.now();
        node.crdt.hlc = tickHLC(node.crdt.hlc);
        node.crdt.vectorClock[this.identity.did] =
            (node.crdt.vectorClock[this.identity.did] || 0) + 1;

        this.removeNodeFromIndexes(node);
        this.persistNode(node);
        this.emit('node:removed', id);
        return true;
    }

    // ─── Edge Operations ────────────────────────────────────────────

    /**
     * Add an edge between two nodes.
     */
    addEdge(input: {
        sourceId: string;
        targetId: string;
        type: GraphEdgeType;
        weight?: number;
        evidence?: string;
    }): MemoryEdge | null {
        // Verify both nodes exist
        const source = this.nodes.get(input.sourceId);
        const target = this.nodes.get(input.targetId);
        if (!source || !target) return null;
        if (source.crdt.tombstone || target.crdt.tombstone) return null;

        // Check max edges limit
        const existingEdges = this.adjacency.get(input.sourceId);
        if (existingEdges && existingEdges.size >= this.config.maxEdgesPerNode) {
            return null;
        }

        // Deduplicate: same source+target+type → update weight
        for (const edgeId of existingEdges || []) {
            const existing = this.edges.get(edgeId);
            if (existing && existing.targetId === input.targetId && existing.type === input.type) {
                existing.weight = Math.max(existing.weight, input.weight ?? 0.5);
                existing.updatedAt = Date.now();
                this.persistEdge(existing);
                return existing;
            }
        }

        const id = `mge_${ulid()}`;
        const now = Date.now();

        const subgraph = this.classifyEdgeSubgraph(input.type);

        const edge: MemoryEdge = {
            id,
            sourceId: input.sourceId,
            targetId: input.targetId,
            type: input.type,
            weight: input.weight ?? 0.5,
            subgraph,
            evidence: input.evidence,
            crdt: {
                hlc: { wallTime: now, logical: 0, nodeId: this.identity.did },
                vectorClock: { [this.identity.did]: 1 },
                tombstone: false,
            },
            createdAt: now,
            updatedAt: now,
        };

        this.edges.set(id, edge);
        this.indexEdge(edge);
        this.persistEdge(edge);
        this.emit('edge:created', edge);

        return edge;
    }

    /**
     * Get edges for a node (outgoing, incoming, or both).
     */
    getEdges(nodeId: string, direction: 'out' | 'in' | 'both' = 'both'): MemoryEdge[] {
        const results: MemoryEdge[] = [];

        if (direction === 'out' || direction === 'both') {
            const outEdges = this.adjacency.get(nodeId);
            if (outEdges) {
                for (const eid of outEdges) {
                    const e = this.edges.get(eid);
                    if (e && !e.crdt.tombstone) results.push(e);
                }
            }
        }

        if (direction === 'in' || direction === 'both') {
            const inEdges = this.reverseAdj.get(nodeId);
            if (inEdges) {
                for (const eid of inEdges) {
                    const e = this.edges.get(eid);
                    if (e && !e.crdt.tombstone) results.push(e);
                }
            }
        }

        return results;
    }

    // ─── Graph Query (HippoRAG 2-inspired PageRank) ─────────────────

    /**
     * Query the memory graph using Personalized PageRank.
     * Seed nodes are determined from the query, then PageRank propagates
     * relevance through the graph structure.
     */
    query(input: GraphQuery): GraphQueryResult {
        // Step 1: Find seed nodes
        let candidates = this.filterNodes(input);
        const seedIds = input.seedNodes || this.findSeeds(input.query || '', candidates);

        // Step 2: Run Personalized PageRank from seeds
        const pageRankScores = this.personalizedPageRank(seedIds);

        // Step 3: Score and rank candidates
        const scored = candidates.map(node => {
            let score = 0;

            // PageRank component (40%)
            const prScore = pageRankScores.get(node.id) || 0;
            score += prScore * 0.4;

            // Text relevance component (35%)
            if (input.query) {
                const textScore = this.textSimilarity(input.query, node);
                score += textScore * 0.35;
            } else {
                score += 0.15; // baseline when no query
            }

            // Recency component (15%)
            const ageHours = (Date.now() - node.lastAccessedAt) / (1000 * 60 * 60);
            const recencyScore = Math.exp(-ageHours / (24 * 30)); // 30-day half-life
            score += recencyScore * 0.15;

            // Confidence component (10%)
            score += node.confidence * 0.1;

            return { ...node, score };
        });

        // Step 4: Sort
        switch (input.sortBy) {
            case 'recency':
                scored.sort((a, b) => b.lastAccessedAt - a.lastAccessedAt);
                break;
            case 'confidence':
                scored.sort((a, b) => b.confidence - a.confidence);
                break;
            case 'access_count':
                scored.sort((a, b) => b.accessCount - a.accessCount);
                break;
            default: // pagerank
                scored.sort((a, b) => b.score - a.score);
        }

        const limit = input.limit || 20;
        const topNodes = scored.slice(0, limit);

        // Collect edges between result nodes
        const resultNodeIds = new Set(topNodes.map(n => n.id));
        const resultEdges: MemoryEdge[] = [];
        for (const node of topNodes) {
            const edges = this.getEdges(node.id);
            for (const edge of edges) {
                if (resultNodeIds.has(edge.sourceId) && resultNodeIds.has(edge.targetId)) {
                    if (!input.edgeTypes || input.edgeTypes.includes(edge.type)) {
                        resultEdges.push(edge);
                    }
                }
            }
        }

        // Deduplicate edges
        const seenEdges = new Set<string>();
        const uniqueEdges = resultEdges.filter(e => {
            if (seenEdges.has(e.id)) return false;
            seenEdges.add(e.id);
            return true;
        });

        // Track access
        for (const node of topNodes) {
            const original = this.nodes.get(node.id);
            if (original) {
                original.accessCount++;
                original.lastAccessedAt = Date.now();
            }
        }

        const tiersFound = [...new Set(topNodes.map(n => n.tier))];
        const sourcesFound = [...new Set(topNodes.map(n => n.source))];

        return {
            nodes: topNodes,
            edges: uniqueEdges,
            stats: {
                totalNodes: topNodes.length,
                totalEdges: uniqueEdges.length,
                avgConfidence: topNodes.length > 0
                    ? topNodes.reduce((s, n) => s + n.confidence, 0) / topNodes.length
                    : 0,
                tiersFound,
                sourcesFound,
            },
        };
    }

    // ─── Conversation Provenance ────────────────────────────────────

    /**
     * Register a new conversation.
     */
    startConversation(input: {
        id: string;
        summary?: string;
        participants?: string[];
        parentConversationId?: string;
        topics?: string[];
    }): ConversationRecord {
        const record: ConversationRecord = {
            id: input.id,
            summary: input.summary || '',
            participants: input.participants || [this.identity.did],
            nodeIds: [],
            startedAt: Date.now(),
            parentConversationId: input.parentConversationId,
            topics: input.topics || [],
        };

        this.conversations.set(record.id, record);
        this.persistConversation(record);

        // Link to parent conversation
        if (input.parentConversationId) {
            const parentConv = this.conversations.get(input.parentConversationId);
            if (parentConv) {
                // Create continuation edges from parent's recent nodes
                const parentNodeIds = parentConv.nodeIds.slice(-5);
                // We'll create these edges after the first node is added
                this.emit('conversation:continued', {
                    from: input.parentConversationId,
                    to: input.id,
                    bridgeNodes: parentNodeIds,
                });
            }
        }

        this.emit('conversation:started', record);
        return record;
    }

    /**
     * End a conversation and trigger episodic distillation.
     */
    endConversation(conversationId: string, summary?: string): ConversationRecord | null {
        const record = this.conversations.get(conversationId);
        if (!record) return null;

        record.endedAt = Date.now();
        if (summary) record.summary = summary;

        this.persistConversation(record);
        this.emit('conversation:ended', record);

        return record;
    }

    /**
     * Get conversation lineage (chain of continuations).
     */
    getConversationLineage(conversationId: string): ConversationRecord[] {
        const lineage: ConversationRecord[] = [];
        let current = this.conversations.get(conversationId);

        while (current) {
            lineage.unshift(current);
            current = current.parentConversationId
                ? this.conversations.get(current.parentConversationId)
                : undefined;
        }

        return lineage;
    }

    // ─── Memory Tier Management (CoALA) ─────────────────────────────

    /**
     * Promote working memories to episodic tier.
     * Called automatically or manually when a conversation ends.
     */
    promoteToEpisodic(conversationId?: string): MemoryNode[] {
        const promoted: MemoryNode[] = [];
        const cutoff = Date.now() - this.config.workingToEpisodicHours * 60 * 60 * 1000;

        for (const node of this.nodes.values()) {
            if (node.crdt.tombstone) continue;
            if (node.tier !== 'working') continue;

            const shouldPromote =
                (conversationId && node.conversationId === conversationId) ||
                (!conversationId && node.createdAt < cutoff);

            if (shouldPromote) {
                this.removeNodeFromIndexes(node);
                node.tier = 'episodic';
                node.updatedAt = Date.now();
                node.crdt.hlc = tickHLC(node.crdt.hlc);
                this.indexNode(node);
                this.persistNode(node);
                promoted.push(node);
            }
        }

        if (promoted.length > 0) {
            this.emit('tier:promoted', { from: 'working', to: 'episodic', count: promoted.length });
        }

        return promoted;
    }

    /**
     * Consolidate episodic memories into semantic tier.
     * Groups related episodic memories and creates distilled semantic nodes.
     * This is the "sleep-time compute" operation (arXiv:2504.13171).
     */
    consolidateToSemantic(options?: {
        /** Only consolidate memories older than this (default: episodicToSemanticDays) */
        minAgeDays?: number;
        /** Only consolidate memories accessed at least this many times */
        minAccessCount?: number;
    }): { consolidated: MemoryNode[]; created: MemoryNode[] } {
        const minAge = (options?.minAgeDays ?? this.config.episodicToSemanticDays) * 24 * 60 * 60 * 1000;
        const minAccess = options?.minAccessCount ?? this.config.minAccessForRetention;
        const cutoff = Date.now() - minAge;

        // Find eligible episodic memories
        const eligible: MemoryNode[] = [];
        for (const node of this.nodes.values()) {
            if (node.crdt.tombstone) continue;
            if (node.tier !== 'episodic') continue;
            if (node.createdAt > cutoff) continue;
            if (node.accessCount < minAccess) continue;
            eligible.push(node);
        }

        if (eligible.length === 0) return { consolidated: [], created: [] };

        // Group by domain + tags using simple clustering
        const clusters = this.clusterByTopics(eligible);
        const created: MemoryNode[] = [];

        for (const cluster of clusters) {
            if (cluster.length < 2) continue; // Need at least 2 memories to consolidate

            // Create a semantic summary node
            const titles = cluster.map(n => n.title).join('; ');
            const allTags = [...new Set(cluster.flatMap(n => n.tags))];
            const allDomains = [...new Set(cluster.flatMap(n => n.domain))];
            const allEntities = [...new Set(cluster.flatMap(n => n.entities))];
            const avgConfidence = cluster.reduce((s, n) => s + n.confidence, 0) / cluster.length;
            const contentParts = cluster.map(n => `## ${n.title}\n${n.summary}`);

            const semanticNode = this.addNode({
                title: `Consolidated: ${titles.slice(0, 100)}`,
                content: contentParts.join('\n\n---\n\n'),
                summary: `Consolidated from ${cluster.length} episodic memories: ${titles.slice(0, 200)}`,
                tier: 'semantic',
                source: 'graph',
                tags: allTags,
                domain: allDomains,
                entities: allEntities,
                confidence: Math.min(1.0, avgConfidence + 0.1), // Slight boost for consolidation
            });

            semanticNode.consolidationCount = 1;

            // Link cluster members to the consolidated node
            for (const member of cluster) {
                this.addEdge({
                    sourceId: semanticNode.id,
                    targetId: member.id,
                    type: 'consolidated_from',
                    weight: 0.8,
                    evidence: 'Sleep-time consolidation',
                });

                // Mark originals as consolidated (bump tier to semantic too)
                this.removeNodeFromIndexes(member);
                member.tier = 'semantic';
                member.consolidationCount++;
                member.updatedAt = Date.now();
                this.indexNode(member);
                this.persistNode(member);
            }

            created.push(semanticNode);
        }

        if (created.length > 0) {
            this.emit('consolidation:complete', {
                consolidated: eligible.length,
                created: created.length,
            });
        }

        return { consolidated: eligible, created };
    }

    // ─── Cross-Layer Import ─────────────────────────────────────────

    /**
     * Import a PersonaVault node into the graph.
     * Creates a graph node + entity edges.
     */
    importFromPersona(personaNode: {
        id: string;
        title: string;
        content: string;
        domain: string;
        type: string;
        tags: string[];
        confidence: number;
        source?: { type: string; actorDid?: string };
    }): MemoryNode {
        // Check if already imported
        const existing = this.sourceIdIndex.get(`persona:${personaNode.id}`);
        if (existing) {
            const node = this.nodes.get(existing);
            if (node && !node.crdt.tombstone) return node;
        }

        const node = this.addNode({
            title: personaNode.title,
            content: personaNode.content,
            tier: 'semantic', // Persona nodes are already personal knowledge
            source: 'persona',
            sourceId: personaNode.id,
            tags: [...personaNode.tags, personaNode.type],
            domain: [personaNode.domain],
            confidence: personaNode.confidence,
        });

        this.sourceIdIndex.set(`persona:${personaNode.id}`, node.id);
        return node;
    }

    /**
     * Import a KnowledgeCard into the graph.
     */
    importFromKnowledge(card: {
        id: string;
        title: string;
        summary: string;
        content: string;
        type: string;
        tags: string[];
        domain: string[];
        entities: string[];
        confidence: number;
        source?: { type: string; id?: string };
    }): MemoryNode {
        const existing = this.sourceIdIndex.get(`knowledge:${card.id}`);
        if (existing) {
            const node = this.nodes.get(existing);
            if (node && !node.crdt.tombstone) return node;
        }

        const node = this.addNode({
            title: card.title,
            content: card.content,
            summary: card.summary,
            tier: 'semantic',
            source: 'knowledge',
            sourceId: card.id,
            tags: [...card.tags, card.type],
            domain: card.domain,
            entities: card.entities,
            confidence: card.confidence,
        });

        this.sourceIdIndex.set(`knowledge:${card.id}`, node.id);
        return node;
    }

    /**
     * Import a SharedMemory entry into the graph.
     */
    importFromSharedMemory(mem: {
        id: string;
        key: string;
        value: string;
        description: string;
        namespace: string;
        tags: string[];
        domain: string[];
        confidence: number;
        author: string;
        authorName?: string;
    }): MemoryNode {
        const existing = this.sourceIdIndex.get(`shared:${mem.id}`);
        if (existing) {
            const node = this.nodes.get(existing);
            if (node && !node.crdt.tombstone) return node;
        }

        const node = this.addNode({
            title: mem.key,
            content: mem.value,
            summary: mem.description,
            tier: 'semantic',
            source: 'shared',
            sourceId: mem.id,
            tags: [...mem.tags, ...mem.namespace.split('/')],
            domain: mem.domain,
            confidence: mem.confidence,
            authorName: mem.authorName,
        });

        this.sourceIdIndex.set(`shared:${mem.id}`, node.id);
        return node;
    }

    // ─── CRDT Sync ──────────────────────────────────────────────────

    /**
     * Create a sync delta for P2P propagation.
     */
    createSyncDelta(since: number): MemoryGraphDelta {
        const modifiedNodes = Array.from(this.nodes.values())
            .filter(n => n.updatedAt > since);
        const modifiedEdges = Array.from(this.edges.values())
            .filter(e => e.updatedAt > since);
        const modifiedConvs = Array.from(this.conversations.values())
            .filter(c => c.startedAt > since || (c.endedAt && c.endedAt > since));

        return {
            deltaId: `mgd_${ulid()}`,
            fromDid: this.identity.did,
            nodes: modifiedNodes,
            edges: modifiedEdges,
            conversations: modifiedConvs,
            timestamp: Date.now(),
        };
    }

    /**
     * Apply a sync delta from a remote peer using CRDT merge.
     */
    applySyncDelta(delta: MemoryGraphDelta): { mergedNodes: number; mergedEdges: number; skipped: number } {
        let mergedNodes = 0;
        let mergedEdges = 0;
        let skipped = 0;

        // Merge nodes
        for (const remote of delta.nodes) {
            if (this.mergeRemoteNode(remote)) mergedNodes++;
            else skipped++;
        }

        // Merge edges
        for (const remote of delta.edges) {
            if (this.mergeRemoteEdge(remote)) mergedEdges++;
            else skipped++;
        }

        // Merge conversations
        for (const remote of delta.conversations) {
            const local = this.conversations.get(remote.id);
            if (!local) {
                this.conversations.set(remote.id, remote);
                this.persistConversation(remote);
                for (const nid of remote.nodeIds) {
                    this.addToConversationIndex(remote.id, nid);
                }
            } else {
                // Merge: union of nodeIds, latest timestamps
                local.nodeIds = [...new Set([...local.nodeIds, ...remote.nodeIds])];
                if (!local.endedAt && remote.endedAt) local.endedAt = remote.endedAt;
                if (remote.summary && remote.summary.length > local.summary.length) {
                    local.summary = remote.summary;
                }
                local.topics = [...new Set([...local.topics, ...remote.topics])];
                this.persistConversation(local);
            }
        }

        this.emit('sync:applied', { deltaId: delta.deltaId, mergedNodes, mergedEdges, skipped });
        return { mergedNodes, mergedEdges, skipped };
    }

    /**
     * Serialize delta for P2P transmission.
     */
    serializeDelta(delta: MemoryGraphDelta): Uint8Array {
        return new TextEncoder().encode(JSON.stringify(delta));
    }

    /**
     * Deserialize delta from P2P transmission.
     */
    deserializeDelta(data: Uint8Array): MemoryGraphDelta {
        return JSON.parse(new TextDecoder().decode(data));
    }

    // ─── Statistics ─────────────────────────────────────────────────

    getStats(): {
        totalNodes: number;
        activeNodes: number;
        totalEdges: number;
        activeEdges: number;
        conversations: number;
        tierCounts: Record<MemoryTier, number>;
        sourceCounts: Record<MemorySource, number>;
        edgeSubgraphCounts: Record<string, number>;
        uniqueEntities: number;
    } {
        let activeNodes = 0;
        let activeEdges = 0;
        const tierCounts: Record<MemoryTier, number> = { working: 0, episodic: 0, semantic: 0, procedural: 0 };
        const sourceCounts: Record<MemorySource, number> = { persona: 0, knowledge: 0, shared: 0, graph: 0 };
        const edgeSubgraphCounts: Record<string, number> = { semantic: 0, temporal: 0, causal: 0, entity: 0 };

        for (const node of this.nodes.values()) {
            if (!node.crdt.tombstone) {
                activeNodes++;
                tierCounts[node.tier]++;
                sourceCounts[node.source]++;
            }
        }

        for (const edge of this.edges.values()) {
            if (!edge.crdt.tombstone) {
                activeEdges++;
                edgeSubgraphCounts[edge.subgraph] = (edgeSubgraphCounts[edge.subgraph] || 0) + 1;
            }
        }

        return {
            totalNodes: this.nodes.size,
            activeNodes,
            totalEdges: this.edges.size,
            activeEdges,
            conversations: this.conversations.size,
            tierCounts,
            sourceCounts,
            edgeSubgraphCounts,
            uniqueEntities: this.entityIndex.size,
        };
    }

    // ─── Private: Personalized PageRank ─────────────────────────────

    private personalizedPageRank(seedIds: string[]): Map<string, number> {
        const scores = new Map<string, number>();
        const N = this.nodes.size;
        if (N === 0 || seedIds.length === 0) return scores;

        const d = this.config.dampingFactor;
        const seedWeight = 1.0 / seedIds.length;

        // Initialize: seeds get high initial score
        for (const node of this.nodes.values()) {
            if (node.crdt.tombstone) continue;
            scores.set(node.id, seedIds.includes(node.id) ? seedWeight : 0);
        }

        // Iterate PageRank
        for (let iter = 0; iter < this.config.pageRankIterations; iter++) {
            const newScores = new Map<string, number>();

            for (const [nodeId, _] of scores) {
                // Teleportation: jump back to seeds
                let score = (1 - d) * (seedIds.includes(nodeId) ? seedWeight : 0);

                // Propagation: accumulate from incoming edges
                const inEdges = this.reverseAdj.get(nodeId);
                if (inEdges) {
                    for (const edgeId of inEdges) {
                        const edge = this.edges.get(edgeId);
                        if (!edge || edge.crdt.tombstone) continue;

                        const sourceScore = scores.get(edge.sourceId) || 0;
                        const outDegree = this.adjacency.get(edge.sourceId)?.size || 1;
                        score += d * (sourceScore / outDegree) * edge.weight;
                    }
                }

                newScores.set(nodeId, score);
            }

            // Update scores
            for (const [k, v] of newScores) {
                scores.set(k, v);
            }
        }

        return scores;
    }

    // ─── Private: Auto-Linking (A-MEM Zettelkasten) ─────────────────

    private autoLink(newNode: MemoryNode): void {
        const linkedNodeIds = new Set<string>();

        // 1. Entity-based linking: connect to nodes that share entities
        for (const entity of newNode.entities) {
            const relatedIds = this.entityIndex.get(entity.toLowerCase());
            if (!relatedIds) continue;

            for (const relatedId of relatedIds) {
                if (relatedId === newNode.id || linkedNodeIds.has(relatedId)) continue;
                const related = this.nodes.get(relatedId);
                if (!related || related.crdt.tombstone) continue;

                // Count shared entities for weight
                const sharedEntities = newNode.entities.filter(e =>
                    related.entities.includes(e),
                );
                const weight = Math.min(1.0, sharedEntities.length * 0.3);

                if (weight >= this.config.autoLinkThreshold) {
                    this.addEdge({
                        sourceId: newNode.id,
                        targetId: relatedId,
                        type: 'related_to',
                        weight,
                        evidence: `Shared entities: ${sharedEntities.join(', ')}`,
                    });
                    linkedNodeIds.add(relatedId);
                }
            }
        }

        // 2. Tag-based linking
        for (const tag of newNode.tags) {
            const relatedIds = this.tagIndex.get(tag.toLowerCase());
            if (!relatedIds) continue;

            for (const relatedId of relatedIds) {
                if (relatedId === newNode.id || linkedNodeIds.has(relatedId)) continue;
                const related = this.nodes.get(relatedId);
                if (!related || related.crdt.tombstone) continue;

                const sharedTags = newNode.tags.filter(t =>
                    related.tags.map(rt => rt.toLowerCase()).includes(t.toLowerCase()),
                );
                const weight = Math.min(1.0, sharedTags.length * 0.2);

                if (weight >= this.config.autoLinkThreshold) {
                    this.addEdge({
                        sourceId: newNode.id,
                        targetId: relatedId,
                        type: 'related_to',
                        weight,
                        evidence: `Shared tags: ${sharedTags.join(', ')}`,
                    });
                    linkedNodeIds.add(relatedId);
                }
            }
        }

        // 3. Conversation continuity: link to recent nodes in same conversation
        if (newNode.conversationId) {
            const convNodes = this.conversationIndex.get(newNode.conversationId);
            if (convNodes) {
                const recentIds = Array.from(convNodes).slice(-3);
                for (const prevId of recentIds) {
                    if (prevId === newNode.id) continue;
                    this.addEdge({
                        sourceId: prevId,
                        targetId: newNode.id,
                        type: 'followed_by',
                        weight: 0.7,
                        evidence: `Same conversation: ${newNode.conversationId}`,
                    });
                }
            }
        }
    }

    // ─── Private: Helpers ───────────────────────────────────────────

    private extractEntities(text: string): string[] {
        // Simple entity extraction: capitalized words/phrases, @mentions, did:key references
        const entities: string[] = [];
        const seen = new Set<string>();

        // Capitalized phrases (2+ words or single capitalized word > 3 chars)
        const capPattern = /\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)+\b/g;
        let match;
        while ((match = capPattern.exec(text)) !== null) {
            const entity = match[0].toLowerCase();
            if (!seen.has(entity)) {
                seen.add(entity);
                entities.push(entity);
            }
        }

        // DID references
        const didPattern = /did:key:z[A-Za-z0-9]+/g;
        while ((match = didPattern.exec(text)) !== null) {
            if (!seen.has(match[0])) {
                seen.add(match[0]);
                entities.push(match[0]);
            }
        }

        return entities.slice(0, 20); // Limit to 20 entities
    }

    private textSimilarity(query: string, node: MemoryNode): number {
        const queryTerms = query.toLowerCase().split(/\s+/).filter(t => t.length > 2);
        if (queryTerms.length === 0) return 0;

        const text = `${node.title} ${node.summary} ${node.tags.join(' ')} ${node.entities.join(' ')}`.toLowerCase();
        let matches = 0;

        for (const term of queryTerms) {
            if (text.includes(term)) matches++;
        }

        return matches / queryTerms.length;
    }

    private findSeeds(query: string, candidates: MemoryNode[]): string[] {
        if (!query || candidates.length === 0) {
            // Use most recently accessed nodes as seeds
            return candidates
                .sort((a, b) => b.lastAccessedAt - a.lastAccessedAt)
                .slice(0, 5)
                .map(n => n.id);
        }

        // Score by text similarity, take top 5
        const scored = candidates.map(n => ({
            id: n.id,
            score: this.textSimilarity(query, n),
        }));

        return scored
            .sort((a, b) => b.score - a.score)
            .slice(0, 5)
            .filter(s => s.score > 0)
            .map(s => s.id);
    }

    private filterNodes(input: GraphQuery): MemoryNode[] {
        const results: MemoryNode[] = [];

        for (const node of this.nodes.values()) {
            if (node.crdt.tombstone) continue;
            if (node.validTo && node.validTo < Date.now()) continue;

            if (input.tier) {
                const tiers = Array.isArray(input.tier) ? input.tier : [input.tier];
                if (!tiers.includes(node.tier)) continue;
            }

            if (input.source) {
                const sources = Array.isArray(input.source) ? input.source : [input.source];
                if (!sources.includes(node.source)) continue;
            }

            if (input.conversationId && node.conversationId !== input.conversationId) continue;

            if (input.minConfidence !== undefined && node.confidence < input.minConfidence) continue;

            if (input.tags?.length) {
                if (!input.tags.some(t => node.tags.includes(t))) continue;
            }

            if (input.domain?.length) {
                if (!input.domain.some(d => node.domain.includes(d))) continue;
            }

            if (input.entities?.length) {
                if (!input.entities.some(e => node.entities.includes(e.toLowerCase()))) continue;
            }

            results.push(node);
        }

        return results;
    }

    private clusterByTopics(nodes: MemoryNode[]): MemoryNode[][] {
        // Simple topic clustering: group by shared domain+tag overlap
        const clusters: MemoryNode[][] = [];
        const assigned = new Set<string>();

        for (const node of nodes) {
            if (assigned.has(node.id)) continue;

            const cluster = [node];
            assigned.add(node.id);

            const nodeTopics = new Set([...node.domain, ...node.tags.map(t => t.toLowerCase())]);

            for (const other of nodes) {
                if (assigned.has(other.id)) continue;

                const otherTopics = new Set([...other.domain, ...other.tags.map(t => t.toLowerCase())]);
                let overlap = 0;
                for (const t of nodeTopics) {
                    if (otherTopics.has(t)) overlap++;
                }

                const similarity = overlap / Math.max(1, Math.min(nodeTopics.size, otherTopics.size));
                if (similarity >= 0.3) {
                    cluster.push(other);
                    assigned.add(other.id);
                }
            }

            clusters.push(cluster);
        }

        return clusters;
    }

    private classifyEdgeSubgraph(type: GraphEdgeType): MemoryEdge['subgraph'] {
        switch (type) {
            case 'preceded_by':
            case 'followed_by':
            case 'concurrent_with':
            case 'supersedes':
                return 'temporal';
            case 'caused_by':
            case 'led_to':
            case 'enabled':
            case 'blocked':
                return 'causal';
            case 'mentions':
            case 'authored_by':
            case 'attested_by':
                return 'entity';
            default:
                return 'semantic';
        }
    }

    // ─── Private: CRDT Merge ────────────────────────────────────────

    private mergeRemoteNode(remote: MemoryNode): boolean {
        const local = this.nodes.get(remote.id);

        if (!local) {
            // New node — accept
            const mergedHlc = receiveHLC(
                { wallTime: Date.now(), logical: 0, nodeId: this.identity.did },
                remote.crdt.hlc,
            );
            const node = { ...remote, crdt: { ...remote.crdt, hlc: mergedHlc } };
            this.nodes.set(node.id, node);
            if (!node.crdt.tombstone) this.indexNode(node);
            this.persistNode(node);
            return true;
        }

        const order = compareVectorClocks(local.crdt.vectorClock, remote.crdt.vectorClock);
        if (order === 'equal' || order === 'after') return false;

        let winner: MemoryNode;
        if (order === 'before') {
            winner = remote;
        } else {
            // Concurrent — LWW on HLC
            winner = compareHLC(local.crdt.hlc, remote.crdt.hlc) >= 0 ? local : remote;
        }

        const merged: MemoryNode = {
            ...winner,
            crdt: {
                hlc: receiveHLC(local.crdt.hlc, remote.crdt.hlc),
                vectorClock: mergeVectorClocks(local.crdt.vectorClock, remote.crdt.vectorClock),
                tombstone: local.crdt.tombstone || remote.crdt.tombstone,
            },
            accessCount: Math.max(local.accessCount, remote.accessCount),
            consolidationCount: Math.max(local.consolidationCount, remote.consolidationCount),
            confidence: Math.max(local.confidence, remote.confidence),
        };

        this.removeNodeFromIndexes(local);
        this.nodes.set(merged.id, merged);
        if (!merged.crdt.tombstone) this.indexNode(merged);
        this.persistNode(merged);
        return true;
    }

    private mergeRemoteEdge(remote: MemoryEdge): boolean {
        const local = this.edges.get(remote.id);

        if (!local) {
            const mergedHlc = receiveHLC(
                { wallTime: Date.now(), logical: 0, nodeId: this.identity.did },
                remote.crdt.hlc,
            );
            const edge = { ...remote, crdt: { ...remote.crdt, hlc: mergedHlc } };
            this.edges.set(edge.id, edge);
            if (!edge.crdt.tombstone) this.indexEdge(edge);
            this.persistEdge(edge);
            return true;
        }

        const order = compareVectorClocks(local.crdt.vectorClock, remote.crdt.vectorClock);
        if (order === 'equal' || order === 'after') return false;

        let winner: MemoryEdge;
        if (order === 'before') {
            winner = remote;
        } else {
            winner = compareHLC(local.crdt.hlc, remote.crdt.hlc) >= 0 ? local : remote;
        }

        const merged: MemoryEdge = {
            ...winner,
            weight: Math.max(local.weight, remote.weight),
            crdt: {
                hlc: receiveHLC(local.crdt.hlc, remote.crdt.hlc),
                vectorClock: mergeVectorClocks(local.crdt.vectorClock, remote.crdt.vectorClock),
                tombstone: local.crdt.tombstone || remote.crdt.tombstone,
            },
        };

        this.edges.set(merged.id, merged);
        if (!merged.crdt.tombstone) this.indexEdge(merged);
        this.persistEdge(merged);
        return true;
    }

    // ─── Private: Indexing ──────────────────────────────────────────

    private indexNode(node: MemoryNode): void {
        // Tier index
        if (!this.tierIndex.has(node.tier)) {
            this.tierIndex.set(node.tier, new Set());
        }
        this.tierIndex.get(node.tier)!.add(node.id);

        // Source index
        if (!this.sourceIndex.has(node.source)) {
            this.sourceIndex.set(node.source, new Set());
        }
        this.sourceIndex.get(node.source)!.add(node.id);

        // Entity index
        for (const entity of node.entities) {
            const key = entity.toLowerCase();
            if (!this.entityIndex.has(key)) {
                this.entityIndex.set(key, new Set());
            }
            this.entityIndex.get(key)!.add(node.id);
        }

        // Tag index
        for (const tag of node.tags) {
            const key = tag.toLowerCase();
            if (!this.tagIndex.has(key)) {
                this.tagIndex.set(key, new Set());
            }
            this.tagIndex.get(key)!.add(node.id);
        }

        // Conversation index
        if (node.conversationId) {
            this.addToConversationIndex(node.conversationId, node.id);
        }

        // Source ID index
        if (node.sourceId && node.source !== 'graph') {
            this.sourceIdIndex.set(`${node.source}:${node.sourceId}`, node.id);
        }
    }

    private removeNodeFromIndexes(node: MemoryNode): void {
        this.tierIndex.get(node.tier)?.delete(node.id);
        this.sourceIndex.get(node.source)?.delete(node.id);
        for (const entity of node.entities) {
            this.entityIndex.get(entity.toLowerCase())?.delete(node.id);
        }
        for (const tag of node.tags) {
            this.tagIndex.get(tag.toLowerCase())?.delete(node.id);
        }
        if (node.conversationId) {
            this.conversationIndex.get(node.conversationId)?.delete(node.id);
        }
    }

    private indexEdge(edge: MemoryEdge): void {
        // Adjacency: source → edges
        if (!this.adjacency.has(edge.sourceId)) {
            this.adjacency.set(edge.sourceId, new Set());
        }
        this.adjacency.get(edge.sourceId)!.add(edge.id);

        // Reverse adjacency: target → edges
        if (!this.reverseAdj.has(edge.targetId)) {
            this.reverseAdj.set(edge.targetId, new Set());
        }
        this.reverseAdj.get(edge.targetId)!.add(edge.id);
    }

    private addToConversation(conversationId: string, nodeId: string): void {
        let record = this.conversations.get(conversationId);
        if (!record) {
            record = {
                id: conversationId,
                summary: '',
                participants: [this.identity.did],
                nodeIds: [],
                startedAt: Date.now(),
                topics: [],
            };
            this.conversations.set(conversationId, record);
        }
        if (!record.nodeIds.includes(nodeId)) {
            record.nodeIds.push(nodeId);
            this.persistConversation(record);
        }
        this.addToConversationIndex(conversationId, nodeId);
    }

    private addToConversationIndex(conversationId: string, nodeId: string): void {
        if (!this.conversationIndex.has(conversationId)) {
            this.conversationIndex.set(conversationId, new Set());
        }
        this.conversationIndex.get(conversationId)!.add(nodeId);
    }

    // ─── Private: Persistence ───────────────────────────────────────

    private persistNode(node: MemoryNode): void {
        this.storage.db.prepare(`
            INSERT OR REPLACE INTO memory_graph_nodes (
                id, title, content, summary, tier, source, source_id,
                conversation_id, author, author_name, tags_json, domain_json,
                entities_json, confidence, access_count, consolidation_count,
                crdt_json, created_at, updated_at, last_accessed_at,
                valid_from, valid_to
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            node.id,
            node.title,
            node.content,
            node.summary,
            node.tier,
            node.source,
            node.sourceId || null,
            node.conversationId || null,
            node.author,
            node.authorName || null,
            JSON.stringify(node.tags),
            JSON.stringify(node.domain),
            JSON.stringify(node.entities),
            node.confidence,
            node.accessCount,
            node.consolidationCount,
            JSON.stringify(node.crdt),
            node.createdAt,
            node.updatedAt,
            node.lastAccessedAt,
            node.validFrom || null,
            node.validTo || null,
        );
    }

    private persistEdge(edge: MemoryEdge): void {
        this.storage.db.prepare(`
            INSERT OR REPLACE INTO memory_graph_edges (
                id, source_id, target_id, type, weight, subgraph,
                evidence, crdt_json, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            edge.id,
            edge.sourceId,
            edge.targetId,
            edge.type,
            edge.weight,
            edge.subgraph,
            edge.evidence || null,
            JSON.stringify(edge.crdt),
            edge.createdAt,
            edge.updatedAt,
        );
    }

    private persistConversation(record: ConversationRecord): void {
        this.storage.db.prepare(`
            INSERT OR REPLACE INTO memory_graph_conversations (
                id, summary, participants_json, node_ids_json,
                started_at, ended_at, parent_conversation_id, topics_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            record.id,
            record.summary,
            JSON.stringify(record.participants),
            JSON.stringify(record.nodeIds),
            record.startedAt,
            record.endedAt || null,
            record.parentConversationId || null,
            JSON.stringify(record.topics),
        );
    }

    private loadFromStorage(): void {
        try {
            // Load nodes
            const nodeRows = this.storage.db.prepare(
                'SELECT * FROM memory_graph_nodes',
            ).all() as any[];

            for (const row of nodeRows) {
                const node: MemoryNode = {
                    id: row.id,
                    title: row.title,
                    content: row.content,
                    summary: row.summary,
                    tier: row.tier,
                    source: row.source,
                    sourceId: row.source_id,
                    conversationId: row.conversation_id,
                    author: row.author,
                    authorName: row.author_name,
                    tags: JSON.parse(row.tags_json || '[]'),
                    domain: JSON.parse(row.domain_json || '[]'),
                    entities: JSON.parse(row.entities_json || '[]'),
                    confidence: row.confidence,
                    accessCount: row.access_count,
                    consolidationCount: row.consolidation_count,
                    crdt: JSON.parse(row.crdt_json),
                    createdAt: row.created_at,
                    updatedAt: row.updated_at,
                    lastAccessedAt: row.last_accessed_at,
                    validFrom: row.valid_from,
                    validTo: row.valid_to,
                };

                this.nodes.set(node.id, node);
                if (!node.crdt.tombstone) this.indexNode(node);
            }

            // Load edges
            const edgeRows = this.storage.db.prepare(
                'SELECT * FROM memory_graph_edges',
            ).all() as any[];

            for (const row of edgeRows) {
                const edge: MemoryEdge = {
                    id: row.id,
                    sourceId: row.source_id,
                    targetId: row.target_id,
                    type: row.type,
                    weight: row.weight,
                    subgraph: row.subgraph,
                    evidence: row.evidence,
                    crdt: JSON.parse(row.crdt_json),
                    createdAt: row.created_at,
                    updatedAt: row.updated_at,
                };

                this.edges.set(edge.id, edge);
                if (!edge.crdt.tombstone) this.indexEdge(edge);
            }

            // Load conversations
            const convRows = this.storage.db.prepare(
                'SELECT * FROM memory_graph_conversations',
            ).all() as any[];

            for (const row of convRows) {
                const conv: ConversationRecord = {
                    id: row.id,
                    summary: row.summary,
                    participants: JSON.parse(row.participants_json || '[]'),
                    nodeIds: JSON.parse(row.node_ids_json || '[]'),
                    startedAt: row.started_at,
                    endedAt: row.ended_at,
                    parentConversationId: row.parent_conversation_id,
                    topics: JSON.parse(row.topics_json || '[]'),
                };

                this.conversations.set(conv.id, conv);
                for (const nid of conv.nodeIds) {
                    this.addToConversationIndex(conv.id, nid);
                }
            }
        } catch {
            // Tables don't exist yet — will be created by migration
        }
    }
}
