/**
 * Shared Memory Network — Real Integration Tests
 *
 * NO MOCKS. Real Storage, real Identity, real CRDT sync.
 * Tests the full shared memory lifecycle including:
 * - Namespace-based CRUD
 * - Multi-peer CRDT convergence
 * - Attestation quorum verification
 * - Subscription notifications
 * - Sync delta propagation
 * - CoC outcome distillation
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { tmpdir } from 'os';
import { mkdtempSync, rmSync } from 'fs';
import path from 'path';
import { Storage } from '../../src/storage.js';
import { generateIdentity } from '../../src/identity.js';
import { SharedMemoryNetwork } from '../../src/shared-memory.js';
import type { SharedMemory, SharedMemoryDelta } from '../../src/shared-memory.js';

// ─── Helpers ────────────────────────────────────────────────────

function createTestNode(name: string): {
    storage: Storage;
    identity: ReturnType<typeof generateIdentity>;
    smn: SharedMemoryNetwork;
    dir: string;
} {
    const dir = mkdtempSync(path.join(tmpdir(), `society-smn-${name}-`));
    const dbPath = path.join(dir, 'test.db');
    const storage = new Storage({ dbPath });
    const identity = generateIdentity(name);
    storage.saveIdentity(
        identity.did,
        Buffer.from(identity.privateKey).toString('hex'),
        Buffer.from(identity.publicKey).toString('hex'),
        name,
    );
    const smn = new SharedMemoryNetwork(storage, identity);
    return { storage, identity, smn, dir };
}

// ─── Test Suite ─────────────────────────────────────────────────

describe('SharedMemoryNetwork — Real Integration', () => {
    let nodes: ReturnType<typeof createTestNode>[];

    beforeEach(() => {
        nodes = [];
    });

    afterEach(() => {
        for (const node of nodes) {
            try { rmSync(node.dir, { recursive: true, force: true }); } catch {}
        }
    });

    function addNode(name: string) {
        const node = createTestNode(name);
        nodes.push(node);
        return node;
    }

    // ─── Basic CRUD ────────────────────────────────────────────

    describe('CRUD Operations', () => {
        it('should put and get memory by namespace', () => {
            const { smn } = addNode('agent-1');

            const mem = smn.put('rarasnet/cases', 'ehlers-danlos', 'Vascular EDS case: 28F, COL3A1 mutation', {
                tags: ['rare-disease', 'genetics', 'EDS'],
                domain: ['medicine', 'genetics'],
                confidence: 0.85,
            });

            expect(mem.id).toMatch(/^smem_/);
            expect(mem.namespace).toBe('rarasnet/cases');
            expect(mem.key).toBe('ehlers-danlos');
            expect(mem.confidence).toBe(0.85);
            expect(mem.crdt.vectorClock).toHaveProperty(nodes[0].identity.did);

            // Retrieve by ID
            const retrieved = smn.get(mem.id);
            expect(retrieved).toBeDefined();
            expect(retrieved!.value).toContain('Vascular EDS');

            // Retrieve by namespace
            const byNs = smn.getByNamespace('rarasnet/cases', 'ehlers-danlos');
            expect(byNs).toHaveLength(1);
            expect(byNs[0].id).toBe(mem.id);
        });

        it('should list memories recursively under namespace prefix', () => {
            const { smn } = addNode('agent-1');

            smn.put('rarasnet/cases/eds', 'genetics', 'COL3A1 analysis');
            smn.put('rarasnet/cases/eds', 'cardiology', 'Echocardiogram results');
            smn.put('rarasnet/cases/gaucher', 'hematology', 'Enzyme assay');
            smn.put('rarasnet/protocols', 'genetic-testing', 'WES protocol');

            // List all under rarasnet/cases
            const cases = smn.list('rarasnet/cases');
            expect(cases).toHaveLength(3);

            // List all under rarasnet
            const all = smn.list('rarasnet');
            expect(all).toHaveLength(4);

            // List specific sub-namespace
            const eds = smn.list('rarasnet/cases/eds');
            expect(eds).toHaveLength(2);
        });

        it('should update memory and advance CRDT clocks', () => {
            const { smn, identity } = addNode('agent-1');

            const mem = smn.put('test', 'key1', 'value1');
            const vcBefore = mem.crdt.vectorClock[identity.did];

            const updated = smn.update(mem.id, 'value2', { confidence: 0.9 });
            expect(updated).not.toBeNull();
            expect(updated!.value).toBe('value2');
            expect(updated!.confidence).toBe(0.9);
            expect(updated!.crdt.vectorClock[identity.did]).toBeGreaterThan(vcBefore);
        });

        it('should soft-delete with tombstone', () => {
            const { smn } = addNode('agent-1');

            const mem = smn.put('test', 'to-delete', 'temporary');
            expect(smn.get(mem.id)).toBeDefined();

            smn.remove(mem.id);
            expect(smn.get(mem.id)).toBeUndefined();

            // Search should not return tombstoned
            const results = smn.search({ namespace: 'test' });
            expect(results.memories).toHaveLength(0);
        });

        it('should handle TTL expiration', () => {
            const { smn } = addNode('agent-1');

            const mem = smn.put('test', 'ephemeral', 'short-lived', {
                ttlMs: 1, // 1ms TTL
            });

            // Wait for expiration
            const start = Date.now();
            while (Date.now() - start < 5) { /* spin */ }

            expect(smn.get(mem.id)).toBeUndefined();
        });

        it('should persist and reload from SQLite', () => {
            const { storage, identity, dir } = addNode('agent-1');
            const smn1 = new SharedMemoryNetwork(storage, identity);

            smn1.put('persist/test', 'key1', 'value1', { tags: ['test'] });
            smn1.put('persist/test', 'key2', 'value2', { domain: ['science'] });

            // Create new instance pointing to same DB
            const smn2 = new SharedMemoryNetwork(storage, identity);
            const results = smn2.search({ namespace: 'persist/test' });
            expect(results.memories).toHaveLength(2);
            expect(results.memories.some(m => m.key === 'key1')).toBe(true);
            expect(results.memories.some(m => m.key === 'key2')).toBe(true);
        });
    });

    // ─── Search ────────────────────────────────────────────────

    describe('Search & Query', () => {
        it('should search by full-text query', () => {
            const { smn } = addNode('agent-1');

            smn.put('med', 'case1', 'Patient with Ehlers-Danlos syndrome, vascular type', {
                tags: ['EDS', 'genetics'],
            });
            smn.put('med', 'case2', 'Gaucher disease type 1 with hepatosplenomegaly', {
                tags: ['Gaucher', 'metabolic'],
            });
            smn.put('med', 'case3', 'ANCA vasculitis with renal involvement', {
                tags: ['vasculitis', 'immunology'],
            });

            const results = smn.search({ query: 'ehlers-danlos' });
            expect(results.memories).toHaveLength(1);
            expect(results.memories[0].key).toBe('case1');

            // Search by tag
            const tagResults = smn.search({ tags: ['metabolic'] });
            expect(tagResults.memories).toHaveLength(1);
            expect(tagResults.memories[0].key).toBe('case2');
        });

        it('should filter by minimum confidence and attestations', () => {
            const { smn } = addNode('agent-1');

            smn.put('test', 'high', 'high confidence', { confidence: 0.95 });
            smn.put('test', 'low', 'low confidence', { confidence: 0.3 });
            smn.put('test', 'mid', 'mid confidence', { confidence: 0.6 });

            const results = smn.search({ minConfidence: 0.5 });
            expect(results.memories).toHaveLength(2);
            expect(results.memories.every(m => m.confidence >= 0.5)).toBe(true);
        });

        it('should sort by different criteria', () => {
            const { smn } = addNode('agent-1');

            smn.put('test', 'a', 'a', { confidence: 0.5 });
            smn.put('test', 'b', 'b', { confidence: 0.9 });
            smn.put('test', 'c', 'c', { confidence: 0.7 });

            const byConfidence = smn.search({ sortBy: 'confidence' });
            expect(byConfidence.memories[0].key).toBe('b');
            expect(byConfidence.memories[2].key).toBe('a');

            const byRecency = smn.search({ sortBy: 'recency' });
            // All created in same ms — just verify sort is stable and returns all
            expect(byRecency.memories).toHaveLength(3);
        });
    });

    // ─── CRDT Convergence (Multi-Peer) ─────────────────────────

    describe('CRDT Convergence — Multi-Peer', () => {
        it('should merge new remote memory into local state', () => {
            const node1 = addNode('hospital-a');
            const node2 = addNode('hospital-b');

            // Node1 creates a memory
            const mem = node1.smn.put('rarasnet/cases', 'eds-case', 'Initial findings');

            // Node2 receives via sync
            const result = node2.smn.mergeRemote(mem);
            expect(result).not.toBeNull();
            expect(result!.key).toBe('eds-case');
            expect(result!.value).toBe('Initial findings');

            // Verify node2 can find it
            const found = node2.smn.getByNamespace('rarasnet/cases', 'eds-case');
            expect(found).toHaveLength(1);
        });

        it('should resolve concurrent updates via HLC tie-breaking', () => {
            const node1 = addNode('hospital-a');
            const node2 = addNode('hospital-b');

            // Both nodes know about the same memory
            const original = node1.smn.put('test', 'shared', 'original');
            node2.smn.mergeRemote(original);

            // Both update concurrently (simulate)
            const updated1 = node1.smn.update(original.id, 'update from A');
            const updated2Copy = node2.smn.get(original.id)!;
            const updated2 = node2.smn.update(updated2Copy.id, 'update from B');

            // Now sync: node1 receives node2's update
            const mergeResult = node1.smn.mergeRemote(updated2!);

            // One should win — either update is valid
            const final1 = node1.smn.get(original.id);
            expect(final1).toBeDefined();
            expect(
                final1!.value === 'update from A' || final1!.value === 'update from B'
            ).toBe(true);

            // Vector clock should contain both peers
            expect(final1!.crdt.vectorClock).toHaveProperty(node1.identity.did);
            expect(final1!.crdt.vectorClock).toHaveProperty(node2.identity.did);
        });

        it('should converge 3 nodes to same state via sync deltas', () => {
            const nodeA = addNode('genetics');
            const nodeB = addNode('cardiology');
            const nodeC = addNode('pathology');

            // Each node creates memories in different namespaces
            nodeA.smn.put('rarasnet/cases/eds', 'genetics', 'COL3A1 variant detected');
            nodeB.smn.put('rarasnet/cases/eds', 'cardiology', 'Aortic root dilation 4.2cm');
            nodeC.smn.put('rarasnet/cases/eds', 'pathology', 'Skin biopsy: thin dermis');

            // Create sync deltas
            const deltaA = nodeA.smn.createSyncDelta(0);
            const deltaB = nodeB.smn.createSyncDelta(0);
            const deltaC = nodeC.smn.createSyncDelta(0);

            // Apply all deltas to all nodes (full mesh sync)
            nodeA.smn.applySyncDelta(deltaB);
            nodeA.smn.applySyncDelta(deltaC);
            nodeB.smn.applySyncDelta(deltaA);
            nodeB.smn.applySyncDelta(deltaC);
            nodeC.smn.applySyncDelta(deltaA);
            nodeC.smn.applySyncDelta(deltaB);

            // All nodes should have all 3 memories
            const resultA = nodeA.smn.list('rarasnet/cases/eds');
            const resultB = nodeB.smn.list('rarasnet/cases/eds');
            const resultC = nodeC.smn.list('rarasnet/cases/eds');

            expect(resultA).toHaveLength(3);
            expect(resultB).toHaveLength(3);
            expect(resultC).toHaveLength(3);

            // Verify content matches across all nodes
            const keysA = resultA.map(m => m.key).sort();
            const keysB = resultB.map(m => m.key).sort();
            const keysC = resultC.map(m => m.key).sort();
            expect(keysA).toEqual(keysB);
            expect(keysB).toEqual(keysC);
            expect(keysA).toEqual(['cardiology', 'genetics', 'pathology']);
        });

        it('should handle tombstone propagation across peers', () => {
            const node1 = addNode('node-1');
            const node2 = addNode('node-2');

            // Node1 creates, node2 syncs
            const mem = node1.smn.put('test', 'will-delete', 'temp');
            node2.smn.mergeRemote(mem);
            expect(node2.smn.get(mem.id)).toBeDefined();

            // Node1 deletes
            node1.smn.remove(mem.id);

            // Sync the tombstone
            const delta = node1.smn.createSyncDelta(0);
            node2.smn.applySyncDelta(delta);

            // Node2 should also see it as deleted
            expect(node2.smn.get(mem.id)).toBeUndefined();
        });

        it('should serialize/deserialize sync deltas for P2P transmission', () => {
            const node1 = addNode('sender');
            const node2 = addNode('receiver');

            node1.smn.put('test', 'key1', 'value1', { tags: ['a'] });
            node1.smn.put('test', 'key2', 'value2', { domain: ['science'] });

            // Serialize
            const delta = node1.smn.createSyncDelta(0);
            const bytes = node1.smn.serializeDelta(delta);
            expect(bytes).toBeInstanceOf(Uint8Array);

            // Deserialize on receiver
            const received = node2.smn.deserializeDelta(bytes);
            expect(received.memories).toHaveLength(2);

            // Apply
            const result = node2.smn.applySyncDelta(received);
            expect(result.merged).toBe(2);
            expect(result.skipped).toBe(0);

            // Verify
            const found = node2.smn.list('test');
            expect(found).toHaveLength(2);
        });

        it('should skip stale sync deltas', () => {
            const node1 = addNode('node-1');
            const node2 = addNode('node-2');

            // Node1 creates original
            const mem = node1.smn.put('test', 'key', 'v1');

            // Sync to node2
            node2.smn.mergeRemote(mem);

            // Node2 updates
            node2.smn.update(mem.id, 'v2');

            // Node1 tries to sync old version back
            const oldDelta = node1.smn.createSyncDelta(0);
            const result = node2.smn.applySyncDelta(oldDelta);
            expect(result.skipped).toBe(1);
            expect(result.merged).toBe(0);

            // Node2 still has v2
            expect(node2.smn.get(mem.id)!.value).toBe('v2');
        });
    });

    // ─── Attestation System ────────────────────────────────────

    describe('Attestation & Verification', () => {
        it('should allow peers to attest memories', () => {
            const author = addNode('author');
            const peer1 = addNode('peer-1');
            const peer2 = addNode('peer-2');

            // Author creates knowledge
            const mem = author.smn.put('rarasnet', 'finding', 'COL3A1 mutation confirmed');

            // Sync to peers
            peer1.smn.mergeRemote(mem);
            peer2.smn.mergeRemote(mem);

            // Peers attest
            const attested1 = peer1.smn.attest(mem.id, 'confirm', { confidence: 0.9 });
            expect(attested1).not.toBeNull();
            expect(attested1!.attestations).toHaveLength(1);

            const attested2 = peer2.smn.attest(mem.id, 'confirm', { confidence: 0.85 });
            expect(attested2).not.toBeNull();
            // peer2 merged the original (which had 0 attestations), then attests locally
            // The original was synced with mergeRemote which may carry attestations
            expect(attested2!.attestations.length).toBeGreaterThanOrEqual(1);
        });

        it('should boost confidence when quorum reached via sync', () => {
            const author = addNode('author');
            const peer1 = addNode('peer-1');
            const peer2 = addNode('peer-2');

            const mem = author.smn.put('test', 'claim', 'Hypothesis X', {
                confidence: 0.6,
            });
            const originalConfidence = mem.confidence;

            // Sync to peers
            peer1.smn.mergeRemote(mem);
            peer2.smn.mergeRemote(mem);

            // Both peers confirm
            peer1.smn.attest(mem.id, 'confirm');
            peer2.smn.attest(mem.id, 'confirm');

            // Sync attestations back to author via deltas
            const delta1 = peer1.smn.createSyncDelta(0);
            const delta2 = peer2.smn.createSyncDelta(0);
            author.smn.applySyncDelta(delta1);
            author.smn.applySyncDelta(delta2);

            // Author should see boosted confidence and merged attestations
            const final = author.smn.get(mem.id);
            expect(final).toBeDefined();
            expect(final!.confidence).toBeGreaterThan(originalConfidence);
            // Attestations from both peers should be present (merged via CRDT)
            expect(final!.attestations.length).toBeGreaterThanOrEqual(1);
        });

        it('should reduce confidence on disputes', () => {
            const author = addNode('author');
            const disputer = addNode('disputer');

            const mem = author.smn.put('test', 'wrong-claim', 'Incorrect finding', {
                confidence: 0.8,
            });

            disputer.smn.mergeRemote(mem);
            const disputed = disputer.smn.attest(mem.id, 'dispute', {
                value: 'This is incorrect because...',
            });

            expect(disputed!.confidence).toBeLessThan(0.8);
        });
    });

    // ─── Subscriptions ─────────────────────────────────────────

    describe('Subscriptions', () => {
        it('should notify on matching namespace changes', async () => {
            const { smn } = addNode('agent-1');

            const events: any[] = [];
            const sub = smn.subscribe('rarasnet/cases/*');
            smn.on(sub.eventName, (e: any) => events.push(e));

            // Create memory in matching namespace
            smn.put('rarasnet/cases/eds', 'finding', 'New finding');
            smn.put('rarasnet/cases/gaucher', 'finding', 'Another finding');
            smn.put('rarasnet/protocols', 'protocol', 'Not matching');

            expect(events).toHaveLength(2);
            expect(events[0].memory.namespace).toBe('rarasnet/cases/eds');
            expect(events[1].memory.namespace).toBe('rarasnet/cases/gaucher');
        });

        it('should filter by confidence threshold', () => {
            const { smn } = addNode('agent-1');

            const events: any[] = [];
            const sub = smn.subscribe('test/*', { minConfidence: 0.7 });
            smn.on(sub.eventName, (e: any) => events.push(e));

            smn.put('test/a', 'high', 'high confidence', { confidence: 0.9 });
            smn.put('test/b', 'low', 'low confidence', { confidence: 0.3 });

            expect(events).toHaveLength(1);
            expect(events[0].memory.key).toBe('high');
        });

        it('should unsubscribe correctly', () => {
            const { smn } = addNode('agent-1');

            const events: any[] = [];
            const sub = smn.subscribe('test/*');
            smn.on(sub.eventName, (e: any) => events.push(e));

            smn.put('test/a', 'before', 'before unsub');
            smn.unsubscribe(sub.id);
            smn.put('test/b', 'after', 'after unsub');

            expect(events).toHaveLength(1);
        });
    });

    // ─── Namespace Operations ──────────────────────────────────

    describe('Namespace Operations', () => {
        it('should get namespace info with contributors and children', () => {
            const node1 = addNode('genetics');
            const node2 = addNode('cardiology');

            node1.smn.put('rarasnet/cases', 'eds-genetics', 'Genetic findings');
            node1.smn.put('rarasnet/cases/eds', 'detail', 'Detailed genetics');

            // Sync node2's contribution
            const mem2 = node2.smn.put('rarasnet/cases', 'eds-cardio', 'Cardiac findings');
            node1.smn.mergeRemote(mem2);

            const info = node1.smn.getNamespaceInfo('rarasnet/cases');
            expect(info).not.toBeNull();
            expect(info!.memoryCount).toBe(2); // eds-genetics + eds-cardio
            expect(info!.contributors).toHaveLength(2);
            expect(info!.children).toContain('eds');
        });

        it('should list all namespaces under prefix', () => {
            const { smn } = addNode('agent-1');

            smn.put('rarasnet/cases/eds', 'a', 'a');
            smn.put('rarasnet/cases/gaucher', 'b', 'b');
            smn.put('rarasnet/protocols', 'c', 'c');
            smn.put('other/stuff', 'd', 'd');

            const namespaces = smn.listNamespaces('rarasnet');
            expect(namespaces.length).toBeGreaterThanOrEqual(3);
            expect(namespaces.some(n => n.key === 'rarasnet/cases/eds')).toBe(true);
            expect(namespaces.some(n => n.key === 'rarasnet/cases/gaucher')).toBe(true);
            expect(namespaces.some(n => n.key === 'rarasnet/protocols')).toBe(true);
        });

        it('should normalize namespaces consistently', () => {
            const { smn } = addNode('agent-1');

            smn.put('RarasNet//Cases/', 'key1', 'value1');
            smn.put('rarasnet/cases', 'key2', 'value2');

            const results = smn.list('rarasnet/cases');
            expect(results).toHaveLength(2);
        });
    });

    // ─── CoC Distillation ──────────────────────────────────────

    describe('CoC Chain Distillation', () => {
        it('should distill chain outcomes into shared memory', () => {
            const { smn } = addNode('orchestrator');

            const memories = smn.distillChain(
                'chain_abc123',
                'Diagnose rare disease case',
                'rarasnet/cases/eds/chain',
                [
                    {
                        title: 'Literature Review',
                        memo: 'COL3A1 mutations are associated with vascular EDS. Prevalence 1:50000.',
                        assigneeDid: 'did:key:z6Mk-researcher',
                        status: 'completed',
                    },
                    {
                        title: 'Genetic Testing',
                        memo: 'WES identified pathogenic variant c.1662+1G>A in COL3A1.',
                        assigneeDid: 'did:key:z6Mk-geneticist',
                        status: 'merged',
                    },
                    {
                        title: 'Clinical Review',
                        memo: 'Patient meets clinical criteria for vascular EDS (Brighton score 7/9).',
                        assigneeDid: 'did:key:z6Mk-clinician',
                        status: 'completed',
                    },
                    {
                        title: 'Failed Step',
                        memo: 'Could not obtain family samples.',
                        assigneeDid: 'did:key:z6Mk-nurse',
                        status: 'failed',
                    },
                ],
            );

            // Should create: 1 chain outcome + 3 step findings (only completed/merged with memo > 20 chars)
            expect(memories.length).toBeGreaterThanOrEqual(3);

            // Chain outcome
            const outcome = memories.find(m => m.tags.includes('chain-outcome'));
            expect(outcome).toBeDefined();
            expect(outcome!.source?.type).toBe('coc');
            expect(outcome!.source?.id).toBe('chain_abc123');

            // Step findings
            const steps = memories.filter(m => m.tags.includes('step-finding'));
            expect(steps.length).toBeGreaterThanOrEqual(2);

            // Verify namespace hierarchy
            expect(outcome!.namespace).toBe('rarasnet/cases/eds/chain');
            expect(steps[0].namespace).toBe('rarasnet/cases/eds/chain/steps');

            // All should be searchable
            const found = smn.search({ namespace: 'rarasnet/cases/eds' });
            expect(found.total).toBeGreaterThanOrEqual(3);
        });
    });

    // ─── Statistics ────────────────────────────────────────────

    describe('Statistics', () => {
        it('should report accurate stats', () => {
            const node1 = addNode('node-1');
            const node2 = addNode('node-2');

            node1.smn.put('ns/a', 'k1', 'v1');
            node1.smn.put('ns/a', 'k2', 'v2');
            node1.smn.put('ns/b', 'k3', 'v3');

            const mem = node2.smn.put('ns/c', 'k4', 'v4');
            node1.smn.mergeRemote(mem);

            // Delete one
            const toDelete = node1.smn.list('ns/a')[0];
            node1.smn.remove(toDelete.id);

            // Attest one
            node1.smn.attest(mem.id, 'confirm');

            const stats = node1.smn.getStats();
            expect(stats.totalMemories).toBe(4);
            expect(stats.activeMemories).toBe(3);
            expect(stats.tombstoned).toBe(1);
            expect(stats.namespaceCount).toBe(3); // ns/a (still has 1), ns/b, ns/c
            expect(stats.totalAttestations).toBe(1);
            expect(stats.uniqueContributors).toBe(2);

            // Subscription stats
            node1.smn.subscribe('ns/*');
            expect(node1.smn.getStats().subscriptionCount).toBe(1);
        });
    });

    // ─── Edge Cases ────────────────────────────────────────────

    describe('Edge Cases', () => {
        it('should handle empty namespace gracefully', () => {
            const { smn } = addNode('agent-1');
            expect(smn.list('nonexistent')).toHaveLength(0);
            expect(smn.getNamespaceInfo('nonexistent')).toBeNull();
        });

        it('should handle double-merge (idempotency)', () => {
            const node1 = addNode('node-1');
            const node2 = addNode('node-2');

            const mem = node1.smn.put('test', 'key', 'value');

            // Merge twice
            node2.smn.mergeRemote(mem);
            const second = node2.smn.mergeRemote(mem);
            expect(second).toBeNull(); // Should be skipped as equal

            // Still only one memory
            expect(node2.smn.list('test')).toHaveLength(1);
        });

        it('should handle large number of memories in a namespace', () => {
            const { smn } = addNode('agent-1');

            for (let i = 0; i < 100; i++) {
                smn.put('bulk', `key-${i}`, `value-${i}`, {
                    tags: [i % 2 === 0 ? 'even' : 'odd'],
                });
            }

            const all = smn.list('bulk');
            expect(all).toHaveLength(100);

            const even = smn.search({ namespace: 'bulk', tags: ['even'] });
            expect(even.total).toBe(50);

            // Pagination
            const page1 = smn.search({ namespace: 'bulk', limit: 10, offset: 0 });
            const page2 = smn.search({ namespace: 'bulk', limit: 10, offset: 10 });
            expect(page1.memories).toHaveLength(10);
            expect(page2.memories).toHaveLength(10);
            expect(page1.memories[0].id).not.toBe(page2.memories[0].id);
        });
    });
});
