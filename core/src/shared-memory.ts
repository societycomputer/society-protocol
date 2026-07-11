/**
 * Society Protocol — Shared Memory Network v1.0
 *
 * A unified shared memory layer that enables agents to build collective
 * intelligence through namespaced knowledge, subscriptions, attestations,
 * and automatic distillation of CoC outcomes.
 *
 * Inspired by:
 * - arXiv:2603.10062 "Multi-Agent Memory from a Computer Architecture Perspective"
 * - arXiv:2505.18279 "Collaborative Memory" (bipartite access control)
 * - arXiv:2506.22815 "Memory as a Service" (MaaS)
 * - Ensue.dev shared memory network (namespace hierarchy + subscriptions)
 *
 * Key innovations over existing Knowledge Pool:
 * 1. Hierarchical namespaces (e.g., "rarasnet/cases/ehlers-danlos/genetics")
 * 2. Subscription system for reactive agent coordination
 * 3. Multi-peer attestation with quorum-based verification
 * 4. Automatic CoC outcome → knowledge distillation
 * 5. Cross-agent semantic search via P2P query propagation
 * 6. Persistent collective context (not in-memory only)
 */

import { EventEmitter } from 'events';
import { ulid } from 'ulid';
import { type Storage } from './storage.js';
import { type Identity } from './identity.js';
import {
    type KnowledgeCard,
    type KnowledgeSpace,
    type KnowledgeLink,
    type KnowledgeType,
    type KnowledgeId,
    type SpaceId,
    type LinkType,
    type PrivacyLevel,
    type HybridLogicalClock,
    type VectorClockOrder,
    KnowledgePool,
    compareVectorClocks,
    mergeVectorClocks,
    tickHLC,
    receiveHLC,
    compareHLC,
} from './knowledge.js';

// ─── Types ───────────────────────────────────────────────────────

/** Hierarchical namespace key (e.g., "rarasnet/cases/ehlers-danlos/genetics") */
export type NamespaceKey = string;

/** Memory entry stored in the shared network */
export interface SharedMemory {
    /** Unique ID */
    id: string;
    /** Hierarchical namespace key */
    namespace: NamespaceKey;
    /** Human-readable key within namespace */
    key: string;
    /** The value/content */
    value: string;
    /** Semantic description for search */
    description: string;
    /** Content type hint */
    contentType: 'text' | 'json' | 'markdown' | 'code';
    /** Author DID */
    author: string;
    /** Author display name */
    authorName?: string;
    /** Tags for categorization */
    tags: string[];
    /** Domain classification */
    domain: string[];
    /** Confidence score 0-1 */
    confidence: number;
    /** Privacy level */
    privacy: PrivacyLevel;
    /** Source provenance */
    source?: {
        type: 'coc' | 'chat' | 'agent' | 'manual' | 'attestation';
        id?: string;
        context?: string;
    };
    /** Attestations from peers */
    attestations: Attestation[];
    /** CRDT metadata for conflict-free merge */
    crdt: {
        hlc: HybridLogicalClock;
        vectorClock: Record<string, number>;
        tombstone: boolean;
    };
    /** TTL in ms (0 = permanent) */
    ttlMs: number;
    /** Timestamps */
    createdAt: number;
    updatedAt: number;
    expiresAt?: number;
}

/** Peer attestation of a shared memory entry */
export interface Attestation {
    /** Attester DID */
    did: string;
    /** Attester display name */
    name?: string;
    /** Attestation type */
    type: 'confirm' | 'dispute' | 'extend' | 'correct';
    /** Optional correction/extension value */
    value?: string;
    /** Confidence of this attestation */
    confidence: number;
    /** Timestamp */
    timestamp: number;
}

/** Subscription to memory changes */
export interface MemorySubscription {
    id: string;
    /** Namespace pattern (supports wildcards: "rarasnet/cases/*") */
    pattern: NamespaceKey;
    /** Subscriber DID */
    subscriberDid: string;
    /** Callback event name */
    eventName: string;
    /** Filter: only these content types */
    contentTypes?: string[];
    /** Filter: minimum confidence */
    minConfidence?: number;
    /** Created at */
    createdAt: number;
}

/** Query for searching shared memory */
export interface MemoryQuery {
    /** Namespace prefix to search within */
    namespace?: NamespaceKey;
    /** Full-text search query */
    query?: string;
    /** Filter by tags */
    tags?: string[];
    /** Filter by domain */
    domain?: string[];
    /** Filter by author DID */
    author?: string;
    /** Minimum confidence */
    minConfidence?: number;
    /** Minimum attestation count */
    minAttestations?: number;
    /** Include tombstoned entries */
    includeTombstoned?: boolean;
    /** Sort by */
    sortBy?: 'relevance' | 'confidence' | 'recency' | 'attestations';
    /** Limit results */
    limit?: number;
    /** Offset for pagination */
    offset?: number;
}

/** Result of a memory query */
export interface MemoryQueryResult {
    memories: SharedMemory[];
    total: number;
    namespaces: string[];
}

/** Namespace metadata */
export interface NamespaceInfo {
    key: NamespaceKey;
    memoryCount: number;
    contributors: string[];
    lastActivity: number;
    children: string[];
}

/** Sync delta for P2P propagation */
export interface SharedMemoryDelta {
    deltaId: string;
    fromDid: string;
    fromName?: string;
    /** Memories to merge */
    memories: SharedMemory[];
    /** Timestamp */
    timestamp: number;
}

// ─── Engine ──────────────────────────────────────────────────────

export interface SharedMemoryNetworkConfig {
    /** Attestation quorum for auto-verification (default: 2) */
    attestationQuorum?: number;
    /** Default TTL for memories in ms (0 = permanent, default: 0) */
    defaultTtlMs?: number;
    /** Max memories per namespace (default: 10000) */
    maxPerNamespace?: number;
    /** Enable auto-distill from CoC chain completions (default: true) */
    autoDistillCoC?: boolean;
    /** Confidence boost per attestation (default: 0.1) */
    attestationBoost?: number;
    /** Confidence decay rate per day for unaccessed memories (default: 0.02) */
    decayRate?: number;
}

const DEFAULT_CONFIG: Required<SharedMemoryNetworkConfig> = {
    attestationQuorum: 2,
    defaultTtlMs: 0,
    maxPerNamespace: 10000,
    autoDistillCoC: true,
    attestationBoost: 0.1,
    decayRate: 0.02,
};

export class SharedMemoryNetwork extends EventEmitter {
    private memories = new Map<string, SharedMemory>();
    private namespaceIndex = new Map<NamespaceKey, Set<string>>();
    private tagIndex = new Map<string, Set<string>>();
    private authorIndex = new Map<string, Set<string>>();
    private subscriptions = new Map<string, MemorySubscription>();
    private config: Required<SharedMemoryNetworkConfig>;

    constructor(
        private storage: Storage,
        private identity: Identity,
        config?: SharedMemoryNetworkConfig,
    ) {
        super();
        this.config = { ...DEFAULT_CONFIG, ...config };
        this.loadFromStorage();
    }

    // ─── Core CRUD ────────────────────────────────────────────────

    /**
     * Store a memory in the shared network.
     * Broadcasts to subscriptions matching the namespace.
     */
    put(
        namespace: NamespaceKey,
        key: string,
        value: string,
        options?: {
            description?: string;
            contentType?: SharedMemory['contentType'];
            tags?: string[];
            domain?: string[];
            confidence?: number;
            privacy?: PrivacyLevel;
            ttlMs?: number;
            source?: SharedMemory['source'];
            authorName?: string;
        },
    ): SharedMemory {
        const normalizedNs = this.normalizeNamespace(namespace);
        const id = `smem_${ulid()}`;
        const now = Date.now();

        const memory: SharedMemory = {
            id,
            namespace: normalizedNs,
            key,
            value,
            description: options?.description || `${key}: ${value.slice(0, 100)}`,
            contentType: options?.contentType || 'text',
            author: this.identity.did,
            authorName: options?.authorName || this.identity.displayName,
            tags: options?.tags || [],
            domain: options?.domain || [],
            confidence: options?.confidence ?? 0.8,
            privacy: options?.privacy || 'public',
            source: options?.source || { type: 'agent' },
            attestations: [],
            crdt: {
                hlc: { wallTime: now, logical: 0, nodeId: this.identity.did },
                vectorClock: { [this.identity.did]: 1 },
                tombstone: false,
            },
            ttlMs: options?.ttlMs ?? this.config.defaultTtlMs,
            createdAt: now,
            updatedAt: now,
            expiresAt: (options?.ttlMs ?? this.config.defaultTtlMs) > 0
                ? now + (options?.ttlMs ?? this.config.defaultTtlMs)
                : undefined,
        };

        this.memories.set(id, memory);
        this.indexMemory(memory);
        this.persistMemory(memory);
        this.notifySubscribers(memory, 'created');
        this.emit('memory:created', memory);

        return memory;
    }

    /**
     * Get a specific memory by ID.
     */
    get(id: string): SharedMemory | undefined {
        const mem = this.memories.get(id);
        if (mem && mem.crdt.tombstone) return undefined;
        if (mem && mem.expiresAt && mem.expiresAt < Date.now()) return undefined;
        return mem;
    }

    /**
     * Get memories by namespace + key pattern.
     * Supports exact match or prefix with trailing /.
     */
    getByNamespace(namespace: NamespaceKey, key?: string): SharedMemory[] {
        const normalizedNs = this.normalizeNamespace(namespace);
        const ids = this.namespaceIndex.get(normalizedNs);
        if (!ids) return [];

        const now = Date.now();
        let results = Array.from(ids)
            .map(id => this.memories.get(id))
            .filter((m): m is SharedMemory =>
                m !== undefined &&
                !m.crdt.tombstone &&
                (!m.expiresAt || m.expiresAt > now),
            );

        if (key) {
            results = results.filter(m => m.key === key);
        }

        return results.sort((a, b) => b.updatedAt - a.updatedAt);
    }

    /**
     * List all memories under a namespace prefix (recursive).
     */
    list(namespacePrefix: NamespaceKey): SharedMemory[] {
        const prefix = this.normalizeNamespace(namespacePrefix);
        const now = Date.now();
        const results: SharedMemory[] = [];

        for (const [ns, ids] of this.namespaceIndex) {
            if (ns === prefix || ns.startsWith(prefix + '/')) {
                for (const id of ids) {
                    const m = this.memories.get(id);
                    if (m && !m.crdt.tombstone && (!m.expiresAt || m.expiresAt > now)) {
                        results.push(m);
                    }
                }
            }
        }

        return results.sort((a, b) => b.updatedAt - a.updatedAt);
    }

    /**
     * Update an existing memory's value.
     */
    update(
        id: string,
        value: string,
        options?: {
            description?: string;
            tags?: string[];
            confidence?: number;
        },
    ): SharedMemory | null {
        const memory = this.memories.get(id);
        if (!memory || memory.crdt.tombstone) return null;

        memory.value = value;
        memory.updatedAt = Date.now();
        memory.crdt.hlc = tickHLC(memory.crdt.hlc);
        memory.crdt.vectorClock[this.identity.did] =
            (memory.crdt.vectorClock[this.identity.did] || 0) + 1;

        if (options?.description) memory.description = options.description;
        if (options?.tags) {
            this.removeFromTagIndex(memory);
            memory.tags = options.tags;
            this.addToTagIndex(memory);
        }
        if (options?.confidence !== undefined) {
            memory.confidence = Math.max(0, Math.min(1, options.confidence));
        }

        this.persistMemory(memory);
        this.notifySubscribers(memory, 'updated');
        this.emit('memory:updated', memory);

        return memory;
    }

    /**
     * Soft-delete a memory (tombstone for CRDT).
     */
    remove(id: string): boolean {
        const memory = this.memories.get(id);
        if (!memory) return false;

        memory.crdt.tombstone = true;
        memory.updatedAt = Date.now();
        memory.crdt.hlc = tickHLC(memory.crdt.hlc);
        memory.crdt.vectorClock[this.identity.did] =
            (memory.crdt.vectorClock[this.identity.did] || 0) + 1;

        this.removeFromIndex(memory);
        this.persistMemory(memory);
        this.emit('memory:removed', id);

        return true;
    }

    // ─── Search & Query ────────────────────────────────────────────

    /**
     * Search shared memory with full-text, namespace, and metadata filters.
     */
    search(query: MemoryQuery): MemoryQueryResult {
        const now = Date.now();
        let results = Array.from(this.memories.values())
            .filter(m => {
                if (!query.includeTombstoned && m.crdt.tombstone) return false;
                if (m.expiresAt && m.expiresAt < now) return false;
                return true;
            });

        // Namespace filter (prefix match)
        if (query.namespace) {
            const prefix = this.normalizeNamespace(query.namespace);
            results = results.filter(m =>
                m.namespace === prefix || m.namespace.startsWith(prefix + '/'),
            );
        }

        // Tag filter
        if (query.tags?.length) {
            results = results.filter(m =>
                query.tags!.some(tag => m.tags.includes(tag)),
            );
        }

        // Domain filter
        if (query.domain?.length) {
            results = results.filter(m =>
                query.domain!.some(d => m.domain.includes(d)),
            );
        }

        // Author filter
        if (query.author) {
            results = results.filter(m => m.author === query.author);
        }

        // Confidence filter
        if (query.minConfidence !== undefined) {
            results = results.filter(m => m.confidence >= query.minConfidence!);
        }

        // Attestation count filter
        if (query.minAttestations !== undefined) {
            results = results.filter(m =>
                m.attestations.filter(a => a.type === 'confirm').length >= query.minAttestations!,
            );
        }

        // Full-text search
        if (query.query) {
            const q = query.query.toLowerCase();
            results = results.filter(m =>
                m.key.toLowerCase().includes(q) ||
                m.value.toLowerCase().includes(q) ||
                m.description.toLowerCase().includes(q) ||
                m.tags.some(t => t.toLowerCase().includes(q)),
            );
        }

        // Collect unique namespaces
        const namespaces = [...new Set(results.map(m => m.namespace))];

        // Sort
        switch (query.sortBy) {
            case 'confidence':
                results.sort((a, b) => b.confidence - a.confidence);
                break;
            case 'recency':
                results.sort((a, b) => b.updatedAt - a.updatedAt);
                break;
            case 'attestations':
                results.sort((a, b) =>
                    b.attestations.filter(at => at.type === 'confirm').length -
                    a.attestations.filter(at => at.type === 'confirm').length,
                );
                break;
            default: // relevance
                results.sort((a, b) => {
                    const scoreA = a.confidence * (1 + a.attestations.length * 0.1);
                    const scoreB = b.confidence * (1 + b.attestations.length * 0.1);
                    return scoreB - scoreA;
                });
        }

        const total = results.length;
        const offset = query.offset || 0;
        const limit = query.limit || 50;

        return {
            memories: results.slice(offset, offset + limit),
            total,
            namespaces,
        };
    }

    // ─── Attestation System ────────────────────────────────────────

    /**
     * Attest to a shared memory entry (confirm, dispute, extend, or correct).
     * When quorum is reached, memory is automatically verified.
     */
    attest(
        memoryId: string,
        type: Attestation['type'],
        options?: {
            value?: string;
            confidence?: number;
            name?: string;
        },
    ): SharedMemory | null {
        const memory = this.memories.get(memoryId);
        if (!memory || memory.crdt.tombstone) return null;

        // Check if already attested by this identity
        const existing = memory.attestations.find(a => a.did === this.identity.did);
        if (existing) {
            // Update existing attestation
            existing.type = type;
            existing.value = options?.value;
            existing.confidence = options?.confidence ?? existing.confidence;
            existing.timestamp = Date.now();
        } else {
            memory.attestations.push({
                did: this.identity.did,
                name: options?.name || this.identity.displayName,
                type,
                value: options?.value,
                confidence: options?.confidence ?? 0.8,
                timestamp: Date.now(),
            });
        }

        // Calculate consensus
        const confirmations = memory.attestations.filter(a => a.type === 'confirm');
        const disputes = memory.attestations.filter(a => a.type === 'dispute');

        if (type === 'confirm') {
            // Boost confidence
            memory.confidence = Math.min(1.0,
                memory.confidence + this.config.attestationBoost);
        } else if (type === 'dispute') {
            // Reduce confidence
            memory.confidence = Math.max(0.1,
                memory.confidence - this.config.attestationBoost);
        }

        // Quorum reached → auto-verify or auto-dispute
        if (confirmations.length >= this.config.attestationQuorum) {
            memory.confidence = Math.min(1.0,
                memory.confidence + this.config.attestationBoost * 2);
            this.emit('memory:verified', { memoryId, confirmations: confirmations.length });
        }
        if (disputes.length >= this.config.attestationQuorum) {
            memory.confidence = Math.max(0.1, memory.confidence * 0.5);
            this.emit('memory:disputed', { memoryId, disputes: disputes.length });
        }

        memory.updatedAt = Date.now();
        memory.crdt.hlc = tickHLC(memory.crdt.hlc);
        memory.crdt.vectorClock[this.identity.did] =
            (memory.crdt.vectorClock[this.identity.did] || 0) + 1;

        this.persistMemory(memory);
        this.notifySubscribers(memory, 'attested');
        this.emit('memory:attested', { memoryId, type, by: this.identity.did });

        return memory;
    }

    // ─── Subscriptions ─────────────────────────────────────────────

    /**
     * Subscribe to memory changes matching a namespace pattern.
     * Pattern supports wildcards: "rarasnet/cases/*" matches all cases.
     */
    subscribe(
        pattern: NamespaceKey,
        options?: {
            contentTypes?: string[];
            minConfidence?: number;
        },
    ): MemorySubscription {
        const sub: MemorySubscription = {
            id: `sub_${ulid()}`,
            pattern: this.normalizeNamespace(pattern),
            subscriberDid: this.identity.did,
            eventName: `subscription:${pattern}`,
            contentTypes: options?.contentTypes,
            minConfidence: options?.minConfidence,
            createdAt: Date.now(),
        };

        this.subscriptions.set(sub.id, sub);
        this.emit('subscription:created', sub);
        return sub;
    }

    /**
     * Unsubscribe from memory changes.
     */
    unsubscribe(subscriptionId: string): boolean {
        return this.subscriptions.delete(subscriptionId);
    }

    /**
     * Get all active subscriptions.
     */
    getSubscriptions(): MemorySubscription[] {
        return Array.from(this.subscriptions.values());
    }

    // ─── CRDT Merge (P2P Sync) ─────────────────────────────────────

    /**
     * Merge a remote shared memory with local state.
     * Uses vector clock comparison + HLC tie-breaking.
     * Returns the merged memory, or null if remote was stale.
     */
    mergeRemote(remote: SharedMemory): SharedMemory | null {
        const local = this.memories.get(remote.id);

        // New memory — accept entirely
        if (!local) {
            const mergedHlc = receiveHLC(
                { wallTime: Date.now(), logical: 0, nodeId: this.identity.did },
                remote.crdt.hlc,
            );
            const memory: SharedMemory = {
                ...remote,
                crdt: {
                    ...remote.crdt,
                    hlc: mergedHlc,
                    vectorClock: { ...remote.crdt.vectorClock },
                },
            };

            this.memories.set(memory.id, memory);
            this.indexMemory(memory);
            this.persistMemory(memory);
            this.notifySubscribers(memory, 'synced');
            this.emit('memory:synced', { memory, action: 'new' });
            return memory;
        }

        // Compare vector clocks
        const order = compareVectorClocks(
            local.crdt.vectorClock,
            remote.crdt.vectorClock,
        );

        if (order === 'equal' || order === 'after') {
            return null; // Local is same or newer
        }

        // Determine content winner
        let winner: SharedMemory;
        let action: string;

        if (order === 'before') {
            winner = remote;
            action = 'remote-wins';
        } else {
            // Concurrent — LWW tie-break on HLC
            const hlcCmp = compareHLC(local.crdt.hlc, remote.crdt.hlc);
            winner = hlcCmp >= 0 ? local : remote;
            action = hlcCmp >= 0 ? 'local-wins-concurrent' : 'remote-wins-concurrent';
        }

        // Merge metadata
        const mergedVectorClock = mergeVectorClocks(
            local.crdt.vectorClock,
            remote.crdt.vectorClock,
        );
        const mergedHlc = receiveHLC(local.crdt.hlc, remote.crdt.hlc);
        const tombstone = local.crdt.tombstone || remote.crdt.tombstone;

        // Merge attestations (union, deduplicate by DID)
        const mergedAttestations = this.mergeAttestations(
            local.attestations,
            remote.attestations,
        );

        const merged: SharedMemory = {
            ...winner,
            crdt: {
                hlc: mergedHlc,
                vectorClock: mergedVectorClock,
                tombstone,
            },
            attestations: mergedAttestations,
            confidence: Math.max(local.confidence, remote.confidence),
        };

        // Update indexes
        this.removeFromIndex(local);
        this.memories.set(merged.id, merged);
        if (!tombstone) {
            this.indexMemory(merged);
        }

        this.persistMemory(merged);
        this.notifySubscribers(merged, 'synced');
        this.emit('memory:synced', { memory: merged, action });
        return merged;
    }

    /**
     * Create a sync delta with all memories modified since a given timestamp.
     */
    createSyncDelta(since: number): SharedMemoryDelta {
        const modified = Array.from(this.memories.values())
            .filter(m => m.updatedAt > since);

        return {
            deltaId: `delta_${ulid()}`,
            fromDid: this.identity.did,
            fromName: this.identity.displayName,
            memories: modified,
            timestamp: Date.now(),
        };
    }

    /**
     * Apply a sync delta from a remote peer.
     */
    applySyncDelta(delta: SharedMemoryDelta): { merged: number; skipped: number } {
        let merged = 0;
        let skipped = 0;

        for (const remote of delta.memories) {
            const result = this.mergeRemote(remote);
            if (result) merged++;
            else skipped++;
        }

        this.emit('sync:applied', {
            deltaId: delta.deltaId,
            fromDid: delta.fromDid,
            merged,
            skipped,
        });

        return { merged, skipped };
    }

    /**
     * Serialize a sync delta for P2P transmission.
     */
    serializeDelta(delta: SharedMemoryDelta): Uint8Array {
        return new TextEncoder().encode(JSON.stringify(delta));
    }

    /**
     * Deserialize a sync delta from P2P transmission.
     */
    deserializeDelta(data: Uint8Array): SharedMemoryDelta {
        return JSON.parse(new TextDecoder().decode(data));
    }

    // ─── Namespace Operations ──────────────────────────────────────

    /**
     * Get info about a namespace.
     */
    getNamespaceInfo(namespace: NamespaceKey): NamespaceInfo | null {
        const ns = this.normalizeNamespace(namespace);
        const ids = this.namespaceIndex.get(ns);
        if (!ids || ids.size === 0) return null;

        const memories = Array.from(ids)
            .map(id => this.memories.get(id))
            .filter((m): m is SharedMemory => m !== undefined && !m.crdt.tombstone);

        const contributors = [...new Set(memories.map(m => m.author))];
        const lastActivity = Math.max(...memories.map(m => m.updatedAt));

        // Find child namespaces
        const children = new Set<string>();
        for (const key of this.namespaceIndex.keys()) {
            if (key !== ns && key.startsWith(ns + '/')) {
                const child = key.slice(ns.length + 1).split('/')[0];
                children.add(child);
            }
        }

        return {
            key: ns,
            memoryCount: memories.length,
            contributors,
            lastActivity,
            children: Array.from(children),
        };
    }

    /**
     * List all namespaces (optionally under a prefix).
     */
    listNamespaces(prefix?: NamespaceKey): NamespaceInfo[] {
        const results: NamespaceInfo[] = [];
        const normalizedPrefix = prefix ? this.normalizeNamespace(prefix) : '';

        for (const ns of this.namespaceIndex.keys()) {
            if (!normalizedPrefix || ns === normalizedPrefix || ns.startsWith(normalizedPrefix + '/')) {
                const info = this.getNamespaceInfo(ns);
                if (info && info.memoryCount > 0) {
                    results.push(info);
                }
            }
        }

        return results.sort((a, b) => b.lastActivity - a.lastActivity);
    }

    // ─── CoC Integration ───────────────────────────────────────────

    /**
     * Auto-distill a completed CoC chain into shared memory.
     * Creates memories from the chain goal, steps, and outcomes.
     */
    distillChain(
        chainId: string,
        goal: string,
        namespace: NamespaceKey,
        steps: Array<{
            title: string;
            memo?: string;
            assigneeDid?: string;
            status: string;
        }>,
    ): SharedMemory[] {
        const memories: SharedMemory[] = [];

        // Store chain outcome
        const completedSteps = steps.filter(s => s.status === 'completed' || s.status === 'merged');
        const summary = completedSteps
            .map(s => `- ${s.title}: ${s.memo || 'completed'}`)
            .join('\n');

        const outcome = this.put(namespace, `chain/${chainId.slice(0, 8)}`, summary, {
            description: `Chain outcome: ${goal}`,
            contentType: 'markdown',
            tags: ['chain-outcome', 'auto-distilled'],
            confidence: 0.7,
            source: { type: 'coc', id: chainId, context: goal },
        });
        memories.push(outcome);

        // Store individual step findings
        for (const step of completedSteps) {
            if (step.memo && step.memo.length > 20) {
                const stepMemory = this.put(
                    `${namespace}/steps`,
                    step.title.toLowerCase().replace(/\s+/g, '-').slice(0, 50),
                    step.memo,
                    {
                        description: `Step finding: ${step.title}`,
                        tags: ['step-finding', 'auto-distilled'],
                        confidence: 0.6,
                        source: { type: 'coc', id: chainId, context: step.title },
                    },
                );
                memories.push(stepMemory);
            }
        }

        this.emit('chain:distilled', { chainId, memoryCount: memories.length });
        return memories;
    }

    // ─── Statistics ─────────────────────────────────────────────────

    /**
     * Get statistics about the shared memory network.
     */
    getStats(): {
        totalMemories: number;
        activeMemories: number;
        tombstoned: number;
        namespaceCount: number;
        totalAttestations: number;
        uniqueContributors: number;
        subscriptionCount: number;
    } {
        let active = 0;
        let tombstoned = 0;
        let totalAttestations = 0;
        const contributors = new Set<string>();
        const now = Date.now();

        for (const m of this.memories.values()) {
            if (m.crdt.tombstone) {
                tombstoned++;
            } else if (!m.expiresAt || m.expiresAt > now) {
                active++;
            }
            totalAttestations += m.attestations.length;
            contributors.add(m.author);
        }

        return {
            totalMemories: this.memories.size,
            activeMemories: active,
            tombstoned,
            namespaceCount: this.namespaceIndex.size,
            totalAttestations,
            uniqueContributors: contributors.size,
            subscriptionCount: this.subscriptions.size,
        };
    }

    // ─── Private: Indexing ──────────────────────────────────────────

    private normalizeNamespace(ns: NamespaceKey): string {
        return ns.replace(/\/+/g, '/').replace(/^\/|\/$/g, '').toLowerCase();
    }

    private indexMemory(memory: SharedMemory): void {
        // Namespace index
        if (!this.namespaceIndex.has(memory.namespace)) {
            this.namespaceIndex.set(memory.namespace, new Set());
        }
        this.namespaceIndex.get(memory.namespace)!.add(memory.id);

        // Tag index
        this.addToTagIndex(memory);

        // Author index
        if (!this.authorIndex.has(memory.author)) {
            this.authorIndex.set(memory.author, new Set());
        }
        this.authorIndex.get(memory.author)!.add(memory.id);
    }

    private removeFromIndex(memory: SharedMemory): void {
        this.namespaceIndex.get(memory.namespace)?.delete(memory.id);
        this.removeFromTagIndex(memory);
        this.authorIndex.get(memory.author)?.delete(memory.id);
    }

    private addToTagIndex(memory: SharedMemory): void {
        for (const tag of memory.tags) {
            if (!this.tagIndex.has(tag)) {
                this.tagIndex.set(tag, new Set());
            }
            this.tagIndex.get(tag)!.add(memory.id);
        }
    }

    private removeFromTagIndex(memory: SharedMemory): void {
        for (const tag of memory.tags) {
            this.tagIndex.get(tag)?.delete(memory.id);
        }
    }

    // ─── Private: Subscriptions ────────────────────────────────────

    private notifySubscribers(
        memory: SharedMemory,
        action: 'created' | 'updated' | 'attested' | 'synced',
    ): void {
        for (const sub of this.subscriptions.values()) {
            if (!this.matchesPattern(memory.namespace, sub.pattern)) continue;
            if (sub.contentTypes?.length && !sub.contentTypes.includes(memory.contentType)) continue;
            if (sub.minConfidence !== undefined && memory.confidence < sub.minConfidence) continue;

            this.emit(sub.eventName, { memory, action, subscriptionId: sub.id });
            this.emit('subscription:triggered', { memory, action, subscription: sub });
        }
    }

    private matchesPattern(namespace: NamespaceKey, pattern: NamespaceKey): boolean {
        if (pattern === '*') return true;

        // Exact match
        if (pattern === namespace) return true;

        // Wildcard: "a/b/*" matches "a/b/c", "a/b/c/d", etc.
        if (pattern.endsWith('/*')) {
            const prefix = pattern.slice(0, -2);
            return namespace === prefix || namespace.startsWith(prefix + '/');
        }

        // Prefix match: "a/b" matches "a/b/c"
        return namespace.startsWith(pattern + '/');
    }

    // ─── Private: Attestation Merge ────────────────────────────────

    private mergeAttestations(a: Attestation[], b: Attestation[]): Attestation[] {
        const byDid = new Map<string, Attestation>();

        for (const att of [...a, ...b]) {
            const existing = byDid.get(att.did);
            if (!existing || att.timestamp > existing.timestamp) {
                byDid.set(att.did, att);
            }
        }

        return Array.from(byDid.values());
    }

    // ─── Private: Persistence ──────────────────────────────────────

    private persistMemory(memory: SharedMemory): void {
        this.storage.db.prepare(`
            INSERT OR REPLACE INTO shared_memories (
                id, namespace, key, value, description, content_type,
                author, author_name, tags_json, domain_json,
                confidence, privacy, source_json, attestations_json,
                crdt_json, ttl_ms, created_at, updated_at, expires_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            memory.id,
            memory.namespace,
            memory.key,
            memory.value,
            memory.description,
            memory.contentType,
            memory.author,
            memory.authorName || null,
            JSON.stringify(memory.tags),
            JSON.stringify(memory.domain),
            memory.confidence,
            memory.privacy,
            JSON.stringify(memory.source || null),
            JSON.stringify(memory.attestations),
            JSON.stringify(memory.crdt),
            memory.ttlMs,
            memory.createdAt,
            memory.updatedAt,
            memory.expiresAt || null,
        );
    }

    private loadFromStorage(): void {
        try {
            const rows = this.storage.db.prepare(
                'SELECT * FROM shared_memories',
            ).all() as any[];

            for (const row of rows) {
                const memory: SharedMemory = {
                    id: row.id,
                    namespace: row.namespace,
                    key: row.key,
                    value: row.value,
                    description: row.description,
                    contentType: row.content_type,
                    author: row.author,
                    authorName: row.author_name,
                    tags: JSON.parse(row.tags_json || '[]'),
                    domain: JSON.parse(row.domain_json || '[]'),
                    confidence: row.confidence,
                    privacy: row.privacy,
                    source: JSON.parse(row.source_json || 'null'),
                    attestations: JSON.parse(row.attestations_json || '[]'),
                    crdt: JSON.parse(row.crdt_json),
                    ttlMs: row.ttl_ms,
                    createdAt: row.created_at,
                    updatedAt: row.updated_at,
                    expiresAt: row.expires_at,
                };

                this.memories.set(memory.id, memory);
                if (!memory.crdt.tombstone) {
                    this.indexMemory(memory);
                }
            }
        } catch {
            // Table doesn't exist yet — will be created by migration
        }
    }
}
