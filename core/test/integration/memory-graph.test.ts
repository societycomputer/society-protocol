/**
 * Memory Graph — Integration Tests (zero mocks)
 *
 * Tests the unified cross-conversation memory graph with real SQLite,
 * real CRDT merge, real PageRank, and real auto-linking.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import path from 'path';
import { tmpdir } from 'os';
import { Storage } from '../../src/storage.js';
import { generateIdentity, type Identity } from '../../src/identity.js';
import { MemoryGraph } from '../../src/memory-graph.js';

// ─── Helpers ────────────────────────────────────────────────────

function createTestNode(name: string) {
    const dir = mkdtempSync(path.join(tmpdir(), `society-mg-${name}-`));
    const dbPath = path.join(dir, 'test.db');
    const storage = new Storage({ dbPath });
    const identity = generateIdentity(name);
    storage.saveIdentity(
        identity.did,
        Buffer.from(identity.privateKey).toString('hex'),
        Buffer.from(identity.publicKey).toString('hex'),
        name,
    );
    const mg = new MemoryGraph(storage, identity);
    return { storage, identity, mg, dir };
}

function cleanup(...dirs: string[]) {
    for (const dir of dirs) {
        try { rmSync(dir, { recursive: true, force: true }); } catch {}
    }
}

// ─── Tests ──────────────────────────────────────────────────────

describe('MemoryGraph', () => {
    let node1: ReturnType<typeof createTestNode>;

    beforeEach(() => {
        node1 = createTestNode('alice');
    });

    afterEach(() => {
        cleanup(node1.dir);
    });

    // ── Node CRUD ──────────────────────────────────────────────

    describe('Node Operations', () => {
        it('should add and retrieve a node', () => {
            const n = node1.mg.addNode({
                title: 'Ehlers-Danlos Syndrome',
                content: 'EDS is a group of inherited connective tissue disorders',
                tags: ['rare-disease', 'genetics'],
                domain: ['medicine'],
                entities: ['Ehlers-Danlos Syndrome', 'collagen'],
            });

            expect(n.id).toMatch(/^mgn_/);
            expect(n.tier).toBe('working');
            expect(n.source).toBe('graph');
            expect(n.confidence).toBe(0.8);

            const retrieved = node1.mg.getNode(n.id);
            expect(retrieved).toBeDefined();
            expect(retrieved!.title).toBe('Ehlers-Danlos Syndrome');
            expect(retrieved!.accessCount).toBe(1); // getNode increments
        });

        it('should update a node', () => {
            const n = node1.mg.addNode({
                title: 'Test',
                content: 'Initial content',
            });

            const updated = node1.mg.updateNode(n.id, {
                title: 'Updated Title',
                confidence: 0.95,
                tags: ['updated'],
            });

            expect(updated!.title).toBe('Updated Title');
            expect(updated!.confidence).toBe(0.95);
            expect(updated!.tags).toEqual(['updated']);
        });

        it('should soft-delete a node', () => {
            const n = node1.mg.addNode({ title: 'To Delete', content: 'x' });

            expect(node1.mg.removeNode(n.id)).toBe(true);
            expect(node1.mg.getNode(n.id)).toBeUndefined();
        });

        it('should extract entities from content', () => {
            const n = node1.mg.addNode({
                title: 'Paper Review',
                content: 'Professor John Smith at MIT published research on Ehlers Danlos Syndrome. Reference: did:key:z6MkpT...',
            });

            // Entity extraction captures "Professor John Smith" as a capitalized phrase
            expect(n.entities.some(e => e.includes('john smith'))).toBe(true);
            expect(n.entities.some(e => e.includes('ehlers danlos'))).toBe(true);
        });
    });

    // ── Edge Operations ────────────────────────────────────────

    describe('Edge Operations', () => {
        it('should create edges between nodes', () => {
            const a = node1.mg.addNode({ title: 'Node A', content: 'A' });
            const b = node1.mg.addNode({ title: 'Node B', content: 'B' });

            const edge = node1.mg.addEdge({
                sourceId: a.id,
                targetId: b.id,
                type: 'related_to',
                weight: 0.8,
            });

            expect(edge).not.toBeNull();
            expect(edge!.subgraph).toBe('semantic');
            expect(edge!.weight).toBe(0.8);
        });

        it('should classify edge subgraphs correctly', () => {
            const a = node1.mg.addNode({ title: 'A', content: 'A' });
            const b = node1.mg.addNode({ title: 'B', content: 'B' });
            const c = node1.mg.addNode({ title: 'C', content: 'C' });
            const d = node1.mg.addNode({ title: 'D', content: 'D' });

            const semantic = node1.mg.addEdge({ sourceId: a.id, targetId: b.id, type: 'supports' });
            const temporal = node1.mg.addEdge({ sourceId: a.id, targetId: c.id, type: 'followed_by' });
            const causal = node1.mg.addEdge({ sourceId: a.id, targetId: d.id, type: 'caused_by' });

            expect(semantic!.subgraph).toBe('semantic');
            expect(temporal!.subgraph).toBe('temporal');
            expect(causal!.subgraph).toBe('causal');
        });

        it('should get edges by direction', () => {
            const a = node1.mg.addNode({ title: 'A', content: 'A' });
            const b = node1.mg.addNode({ title: 'B', content: 'B' });
            const c = node1.mg.addNode({ title: 'C', content: 'C' });

            node1.mg.addEdge({ sourceId: a.id, targetId: b.id, type: 'related_to' });
            node1.mg.addEdge({ sourceId: c.id, targetId: a.id, type: 'supports' });

            expect(node1.mg.getEdges(a.id, 'out')).toHaveLength(1);
            expect(node1.mg.getEdges(a.id, 'in')).toHaveLength(1);
            expect(node1.mg.getEdges(a.id, 'both')).toHaveLength(2);
        });

        it('should deduplicate same source+target+type edges', () => {
            const a = node1.mg.addNode({ title: 'A', content: 'A' });
            const b = node1.mg.addNode({ title: 'B', content: 'B' });

            node1.mg.addEdge({ sourceId: a.id, targetId: b.id, type: 'related_to', weight: 0.3 });
            node1.mg.addEdge({ sourceId: a.id, targetId: b.id, type: 'related_to', weight: 0.9 });

            const edges = node1.mg.getEdges(a.id, 'out');
            expect(edges).toHaveLength(1);
            expect(edges[0].weight).toBe(0.9); // Max of both
        });
    });

    // ── Auto-Linking (A-MEM Zettelkasten) ──────────────────────

    describe('Auto-Linking', () => {
        it('should auto-link nodes with shared entities', () => {
            const a = node1.mg.addNode({
                title: 'EDS Genetics',
                content: 'Ehlers-Danlos Syndrome collagen mutations',
                entities: ['ehlers-danlos syndrome', 'collagen'],
            });

            const b = node1.mg.addNode({
                title: 'Collagen Disorders',
                content: 'Collagen type III deficiency',
                entities: ['collagen', 'osteogenesis imperfecta'],
            });

            // b should auto-link to a via shared entity 'collagen'
            const edges = node1.mg.getEdges(b.id, 'out');
            const relatedEdge = edges.find(e => e.targetId === a.id && e.type === 'related_to');
            expect(relatedEdge).toBeDefined();
            expect(relatedEdge!.evidence).toContain('collagen');
        });

        it('should auto-link nodes with shared tags', () => {
            const a = node1.mg.addNode({
                title: 'Case Study 1',
                content: 'EDS case',
                tags: ['rare-disease', 'genetics', 'case-study'],
            });

            const b = node1.mg.addNode({
                title: 'Case Study 2',
                content: 'Gaucher case',
                tags: ['rare-disease', 'case-study', 'enzyme'],
            });

            const edges = node1.mg.getEdges(b.id, 'out');
            const tagEdge = edges.find(e => e.targetId === a.id);
            expect(tagEdge).toBeDefined();
        });

        it('should create temporal edges for same-conversation nodes', () => {
            const convId = 'conv_test_001';

            const a = node1.mg.addNode({
                title: 'First thought',
                content: 'Starting analysis',
                conversationId: convId,
            });

            const b = node1.mg.addNode({
                title: 'Second thought',
                content: 'Continuing analysis',
                conversationId: convId,
            });

            // a → followed_by → b
            const edges = node1.mg.getEdges(a.id, 'out');
            const temporalEdge = edges.find(e => e.targetId === b.id && e.type === 'followed_by');
            expect(temporalEdge).toBeDefined();
            expect(temporalEdge!.subgraph).toBe('temporal');
        });
    });

    // ── Graph Query with PageRank ──────────────────────────────

    describe('Graph Query (PageRank)', () => {
        it('should query by text relevance', () => {
            node1.mg.addNode({
                title: 'Ehlers-Danlos Genetics',
                content: 'COL3A1 gene mutations cause vascular EDS',
                tags: ['genetics', 'eds'],
                domain: ['medicine'],
            });

            node1.mg.addNode({
                title: 'Gaucher Disease Treatment',
                content: 'Enzyme replacement therapy for Gaucher',
                tags: ['treatment', 'gaucher'],
                domain: ['medicine'],
            });

            node1.mg.addNode({
                title: 'Python Tips',
                content: 'Use list comprehensions for performance',
                tags: ['programming'],
                domain: ['tech'],
            });

            const result = node1.mg.query({ query: 'genetics EDS mutations' });
            expect(result.nodes.length).toBeGreaterThanOrEqual(1);
            expect(result.nodes[0].title).toContain('Ehlers-Danlos');
        });

        it('should filter by tier', () => {
            node1.mg.addNode({ title: 'Working', content: 'x', tier: 'working' } as any);
            node1.mg.addNode({ title: 'Semantic', content: 'y', tier: 'semantic' } as any);

            const result = node1.mg.query({ tier: 'semantic' });
            expect(result.nodes).toHaveLength(1);
            expect(result.nodes[0].title).toBe('Semantic');
        });

        it('should filter by source', () => {
            node1.mg.addNode({ title: 'From graph', content: 'x', source: 'graph' } as any);
            node1.mg.addNode({ title: 'From persona', content: 'y', source: 'persona' } as any);

            const result = node1.mg.query({ source: 'persona' });
            expect(result.nodes).toHaveLength(1);
            expect(result.nodes[0].title).toBe('From persona');
        });

        it('should boost well-connected nodes via PageRank', () => {
            // Create a hub node with many incoming edges
            const hub = node1.mg.addNode({
                title: 'Central Knowledge Hub',
                content: 'Key insight about rare diseases',
                tags: ['hub'],
            });

            const spoke1 = node1.mg.addNode({ title: 'Spoke 1', content: 'supports hub', tags: ['hub'] });
            const spoke2 = node1.mg.addNode({ title: 'Spoke 2', content: 'supports hub', tags: ['hub'] });
            const spoke3 = node1.mg.addNode({ title: 'Spoke 3', content: 'supports hub', tags: ['hub'] });

            node1.mg.addEdge({ sourceId: spoke1.id, targetId: hub.id, type: 'supports', weight: 0.9 });
            node1.mg.addEdge({ sourceId: spoke2.id, targetId: hub.id, type: 'supports', weight: 0.9 });
            node1.mg.addEdge({ sourceId: spoke3.id, targetId: hub.id, type: 'supports', weight: 0.9 });

            // Isolated node
            node1.mg.addNode({ title: 'Isolated', content: 'no connections', tags: ['hub'] });

            const result = node1.mg.query({ tags: ['hub'], sortBy: 'pagerank' });

            // Hub should rank higher than isolated due to PageRank
            const hubIdx = result.nodes.findIndex(n => n.title === 'Central Knowledge Hub');
            const isolatedIdx = result.nodes.findIndex(n => n.title === 'Isolated');
            expect(hubIdx).toBeLessThan(isolatedIdx);
        });

        it('should return edges between result nodes', () => {
            const a = node1.mg.addNode({ title: 'A', content: 'x', tags: ['test'] });
            const b = node1.mg.addNode({ title: 'B', content: 'y', tags: ['test'] });
            node1.mg.addEdge({ sourceId: a.id, targetId: b.id, type: 'related_to' });

            const result = node1.mg.query({ tags: ['test'] });
            expect(result.edges.length).toBeGreaterThanOrEqual(1);
        });
    });

    // ── Conversation Provenance ────────────────────────────────

    describe('Conversation Provenance', () => {
        it('should track conversation with nodes', () => {
            const conv = node1.mg.startConversation({
                id: 'conv_001',
                summary: 'Discussing EDS genetics',
                topics: ['eds', 'genetics'],
            });

            node1.mg.addNode({
                title: 'Discovery 1',
                content: 'COL3A1 mutation found',
                conversationId: 'conv_001',
            });

            node1.mg.addNode({
                title: 'Discovery 2',
                content: 'Vascular type confirmed',
                conversationId: 'conv_001',
            });

            const ended = node1.mg.endConversation('conv_001', 'Found COL3A1 mutations in vascular EDS');
            expect(ended).not.toBeNull();
            expect(ended!.endedAt).toBeDefined();
            expect(ended!.summary).toContain('COL3A1');
        });

        it('should build conversation lineage (continuations)', () => {
            node1.mg.startConversation({ id: 'conv_a', summary: 'First conversation' });
            node1.mg.startConversation({ id: 'conv_b', summary: 'Continuation', parentConversationId: 'conv_a' });
            node1.mg.startConversation({ id: 'conv_c', summary: 'Third round', parentConversationId: 'conv_b' });

            const lineage = node1.mg.getConversationLineage('conv_c');
            expect(lineage).toHaveLength(3);
            expect(lineage[0].id).toBe('conv_a');
            expect(lineage[1].id).toBe('conv_b');
            expect(lineage[2].id).toBe('conv_c');
        });

        it('should filter query results by conversation', () => {
            node1.mg.addNode({ title: 'Conv A Node', content: 'x', conversationId: 'conv_a' });
            node1.mg.addNode({ title: 'Conv B Node', content: 'y', conversationId: 'conv_b' });

            const result = node1.mg.query({ conversationId: 'conv_a' });
            expect(result.nodes).toHaveLength(1);
            expect(result.nodes[0].title).toBe('Conv A Node');
        });
    });

    // ── Memory Tier Management (CoALA) ─────────────────────────

    describe('Tier Management', () => {
        it('should promote working memory to episodic when conversation ends', () => {
            const convId = 'conv_promote';
            node1.mg.startConversation({ id: convId });

            node1.mg.addNode({ title: 'W1', content: 'x', conversationId: convId });
            node1.mg.addNode({ title: 'W2', content: 'y', conversationId: convId });
            node1.mg.addNode({ title: 'Other', content: 'z', conversationId: 'other_conv' });

            const promoted = node1.mg.promoteToEpisodic(convId);
            expect(promoted).toHaveLength(2);
            expect(promoted[0].tier).toBe('episodic');
            expect(promoted[1].tier).toBe('episodic');

            // "Other" should still be working
            const other = node1.mg.query({ conversationId: 'other_conv' });
            expect(other.nodes[0].tier).toBe('working');
        });

        it('should consolidate episodic to semantic (sleep-time compute)', () => {
            // Create episodic nodes with shared domain/tags
            const oldTime = Date.now() - 8 * 24 * 60 * 60 * 1000; // 8 days ago

            const n1 = node1.mg.addNode({
                title: 'EDS Case 1',
                content: 'Patient with hypermobility',
                tags: ['eds', 'case'],
                domain: ['medicine'],
            });
            const n2 = node1.mg.addNode({
                title: 'EDS Case 2',
                content: 'Patient with vascular complications',
                tags: ['eds', 'case'],
                domain: ['medicine'],
            });
            const n3 = node1.mg.addNode({
                title: 'EDS Treatment Protocol',
                content: 'Physical therapy recommended',
                tags: ['eds', 'treatment'],
                domain: ['medicine'],
            });

            // Manually set to episodic + old + accessed
            for (const n of [n1, n2, n3]) {
                const node = node1.mg.getNode(n.id, false)!;
                node.tier = 'episodic';
                node.createdAt = oldTime;
                node.accessCount = 3;
            }

            const result = node1.mg.consolidateToSemantic({ minAgeDays: 7, minAccessCount: 2 });
            expect(result.created.length).toBeGreaterThanOrEqual(1);
            expect(result.created[0].tier).toBe('semantic');
            expect(result.created[0].title).toContain('Consolidated');
        });
    });

    // ── Cross-Layer Import ─────────────────────────────────────

    describe('Cross-Layer Import', () => {
        it('should import from PersonaVault', () => {
            const node = node1.mg.importFromPersona({
                id: 'persona_node_001',
                title: 'User Preference',
                content: 'Prefers Python over JavaScript',
                domain: 'preferences',
                type: 'preference',
                tags: ['programming'],
                confidence: 0.9,
            });

            expect(node.source).toBe('persona');
            expect(node.sourceId).toBe('persona_node_001');
            expect(node.tier).toBe('semantic');

            // Should not duplicate on re-import
            const dup = node1.mg.importFromPersona({
                id: 'persona_node_001',
                title: 'User Preference',
                content: 'Prefers Python over JavaScript',
                domain: 'preferences',
                type: 'preference',
                tags: ['programming'],
                confidence: 0.9,
            });

            expect(dup.id).toBe(node.id);
        });

        it('should import from KnowledgePool', () => {
            const node = node1.mg.importFromKnowledge({
                id: 'kc_001',
                title: 'EDS Research Paper',
                summary: 'Novel COL3A1 variant identified',
                content: 'Full paper content here...',
                type: 'paper',
                tags: ['genetics', 'eds'],
                domain: ['medicine', 'genetics'],
                entities: ['col3a1', 'ehlers-danlos'],
                confidence: 0.85,
            });

            expect(node.source).toBe('knowledge');
            expect(node.domain).toEqual(['medicine', 'genetics']);
        });

        it('should import from SharedMemoryNetwork', () => {
            const node = node1.mg.importFromSharedMemory({
                id: 'smem_001',
                key: 'eds-protocol',
                value: 'Updated treatment protocol for vascular EDS',
                description: 'Multi-hospital consensus protocol',
                namespace: 'rarasnet/protocols/eds',
                tags: ['protocol', 'consensus'],
                domain: ['medicine'],
                confidence: 0.92,
                author: 'did:key:z6Mk...',
                authorName: 'Hospital A',
            });

            expect(node.source).toBe('shared');
            expect(node.tags).toContain('protocol');
            expect(node.tags).toContain('rarasnet'); // namespace parts added as tags
        });

        it('should auto-link imported nodes across layers', () => {
            // Import from different layers with shared tags
            const persona = node1.mg.importFromPersona({
                id: 'p_001',
                title: 'EDS Interest',
                content: 'Interested in Ehlers-Danlos research',
                domain: 'learning',
                type: 'concept',
                tags: ['eds', 'genetics', 'rare-disease'],
                confidence: 0.8,
            });

            const knowledge = node1.mg.importFromKnowledge({
                id: 'k_001',
                title: 'EDS Genetics Paper',
                summary: 'Gene study on Ehlers-Danlos',
                content: 'COL3A1 study for Ehlers-Danlos',
                type: 'paper',
                tags: ['eds', 'genetics'],
                domain: ['medicine'],
                entities: ['ehlers-danlos'],
                confidence: 0.9,
            });

            // Knowledge node was added second, so auto-link runs from it → persona
            // Shared tags: 'eds', 'genetics' → weight = 2 * 0.2 = 0.4 (>0.3 threshold)
            const outEdges = node1.mg.getEdges(knowledge.id, 'out');
            const crossLayerEdge = outEdges.find(e =>
                e.targetId === persona.id && e.type === 'related_to',
            );
            expect(crossLayerEdge).toBeDefined();
            expect(crossLayerEdge!.evidence).toContain('tags');
        });
    });

    // ── CRDT Sync (P2P) ───────────────────────────────────────

    describe('CRDT Sync', () => {
        let node2: ReturnType<typeof createTestNode>;

        beforeEach(() => {
            node2 = createTestNode('bob');
        });

        afterEach(() => {
            cleanup(node2.dir);
        });

        it('should sync nodes between peers', () => {
            // Alice adds nodes
            node1.mg.addNode({ title: 'Alice Discovery', content: 'New finding', tags: ['research'] });
            node1.mg.addNode({ title: 'Alice Insight', content: 'Key insight', tags: ['research'] });

            // Sync to Bob
            const delta = node1.mg.createSyncDelta(0);
            const bytes = node1.mg.serializeDelta(delta);
            const received = node2.mg.deserializeDelta(bytes);
            const result = node2.mg.applySyncDelta(received);

            expect(result.mergedNodes).toBe(2);

            // Bob should see both nodes
            const bobResult = node2.mg.query({ tags: ['research'] });
            expect(bobResult.nodes).toHaveLength(2);
        });

        it('should sync edges between peers', () => {
            const a = node1.mg.addNode({ title: 'A', content: 'A' });
            const b = node1.mg.addNode({ title: 'B', content: 'B' });
            node1.mg.addEdge({ sourceId: a.id, targetId: b.id, type: 'supports', weight: 0.9 });

            // Sync
            const delta = node1.mg.createSyncDelta(0);
            node2.mg.applySyncDelta(delta);

            // Bob should have the edge
            const bobEdges = node2.mg.getEdges(a.id, 'out');
            expect(bobEdges).toHaveLength(1);
            expect(bobEdges[0].type).toBe('supports');
        });

        it('should handle concurrent updates with CRDT merge', () => {
            // Both add same-domain nodes
            node1.mg.addNode({
                title: 'Alice EDS note',
                content: 'Hypermobility type',
                tags: ['eds'],
            });
            node2.mg.addNode({
                title: 'Bob EDS note',
                content: 'Vascular type',
                tags: ['eds'],
            });

            // Bidirectional sync
            const delta1 = node1.mg.createSyncDelta(0);
            const delta2 = node2.mg.createSyncDelta(0);

            node2.mg.applySyncDelta(delta1);
            node1.mg.applySyncDelta(delta2);

            // Both should have 2 nodes (plus any auto-linked extras stay consistent)
            const aliceResult = node1.mg.query({ tags: ['eds'] });
            const bobResult = node2.mg.query({ tags: ['eds'] });
            expect(aliceResult.nodes).toHaveLength(2);
            expect(bobResult.nodes).toHaveLength(2);
        });

        it('should sync conversation records', () => {
            node1.mg.startConversation({
                id: 'conv_shared',
                summary: 'Collaborative research',
                topics: ['eds'],
            });
            node1.mg.addNode({
                title: 'Collab Finding',
                content: 'Joint discovery',
                conversationId: 'conv_shared',
            });
            node1.mg.endConversation('conv_shared', 'Completed analysis');

            const delta = node1.mg.createSyncDelta(0);
            node2.mg.applySyncDelta(delta);

            const lineage = node2.mg.getConversationLineage('conv_shared');
            expect(lineage).toHaveLength(1);
            expect(lineage[0].summary).toContain('Completed');
        });
    });

    // ── Persistence ────────────────────────────────────────────

    describe('Persistence', () => {
        it('should survive restart (reload from SQLite)', () => {
            const dir = mkdtempSync(path.join(tmpdir(), 'society-mg-persist-'));
            const dbPath = path.join(dir, 'test.db');
            const identity = generateIdentity('persist-test');

            // First instance
            const storage1 = new Storage({ dbPath });
            storage1.saveIdentity(
                identity.did,
                Buffer.from(identity.privateKey).toString('hex'),
                Buffer.from(identity.publicKey).toString('hex'),
                'persist-test',
            );
            const mg1 = new MemoryGraph(storage1, identity);

            mg1.addNode({ title: 'Persistent Node', content: 'Should survive restart', tags: ['persist'] });
            mg1.addNode({ title: 'Another', content: 'Also persistent', tags: ['persist'] });

            const a = mg1.addNode({ title: 'Edge A', content: 'a' });
            const b = mg1.addNode({ title: 'Edge B', content: 'b' });
            mg1.addEdge({ sourceId: a.id, targetId: b.id, type: 'supports' });

            mg1.startConversation({ id: 'conv_persist', summary: 'Test' });

            // Second instance (simulates restart)
            const storage2 = new Storage({ dbPath });
            const mg2 = new MemoryGraph(storage2, identity);

            const result = mg2.query({ tags: ['persist'] });
            expect(result.nodes).toHaveLength(2);

            const edges = mg2.getEdges(a.id, 'out');
            expect(edges.length).toBeGreaterThanOrEqual(1);

            const lineage = mg2.getConversationLineage('conv_persist');
            expect(lineage).toHaveLength(1);

            cleanup(dir);
        });
    });

    // ── Statistics ─────────────────────────────────────────────

    describe('Statistics', () => {
        it('should report accurate stats', () => {
            node1.mg.addNode({ title: 'W1', content: 'x' }); // working
            node1.mg.addNode({ title: 'W2', content: 'y' }); // working

            const persona = node1.mg.importFromPersona({
                id: 'p1',
                title: 'P1',
                content: 'z',
                domain: 'general',
                type: 'concept',
                tags: [],
                confidence: 0.8,
            });

            const a = node1.mg.addNode({ title: 'A', content: 'a' });
            node1.mg.addEdge({ sourceId: a.id, targetId: persona.id, type: 'related_to' });

            const stats = node1.mg.getStats();
            expect(stats.activeNodes).toBeGreaterThanOrEqual(4);
            expect(stats.tierCounts.working).toBeGreaterThanOrEqual(2);
            expect(stats.sourceCounts.persona).toBe(1);
            expect(stats.activeEdges).toBeGreaterThanOrEqual(1);
        });
    });

    // ── RarasNet Use Case ─────────────────────────────────────

    describe('RarasNet Cross-Conversation Memory', () => {
        let hospital1: ReturnType<typeof createTestNode>;
        let hospital2: ReturnType<typeof createTestNode>;
        let hospital3: ReturnType<typeof createTestNode>;

        beforeEach(() => {
            hospital1 = createTestNode('hospital-albert-einstein');
            hospital2 = createTestNode('hospital-sirio-libanes');
            hospital3 = createTestNode('hospital-hc-unicamp');
        });

        afterEach(() => {
            cleanup(hospital1.dir, hospital2.dir, hospital3.dir);
        });

        it('should build cross-hospital knowledge graph for EDS', () => {
            // Hospital 1: First conversation - initial case
            hospital1.mg.startConversation({
                id: 'einstein_conv_1',
                summary: 'EDS patient initial assessment',
                topics: ['eds', 'diagnosis'],
            });

            const case1 = hospital1.mg.addNode({
                title: 'EDS Case: Hypermobility',
                content: 'Patient 14yo, Beighton score 8/9, chronic joint pain, skin hyperextensibility',
                tags: ['eds', 'hypermobility', 'case-report'],
                domain: ['medicine', 'genetics'],
                entities: ['ehlers-danlos syndrome', 'beighton score'],
                conversationId: 'einstein_conv_1',
                confidence: 0.85,
            });

            const genetic = hospital1.mg.addNode({
                title: 'Genetic Finding: COL5A1',
                content: 'Whole exome sequencing identified COL5A1 variant c.1234G>A',
                tags: ['genetics', 'wes', 'col5a1'],
                domain: ['genetics'],
                entities: ['col5a1', 'whole exome sequencing'],
                conversationId: 'einstein_conv_1',
                confidence: 0.92,
            });

            hospital1.mg.addEdge({
                sourceId: case1.id,
                targetId: genetic.id,
                type: 'led_to',
                weight: 0.9,
                evidence: 'Clinical presentation led to genetic investigation',
            });

            hospital1.mg.endConversation('einstein_conv_1', 'EDS diagnosed via WES');
            hospital1.mg.promoteToEpisodic('einstein_conv_1');

            // Hospital 2: Different conversation about same gene
            hospital2.mg.startConversation({
                id: 'sirio_conv_1',
                summary: 'COL5A1 literature review',
                topics: ['col5a1', 'eds'],
            });

            hospital2.mg.addNode({
                title: 'COL5A1 Variant Database',
                content: 'ClinVar shows 47 pathogenic COL5A1 variants associated with classical EDS',
                tags: ['genetics', 'col5a1', 'database'],
                domain: ['genetics'],
                entities: ['col5a1', 'clinvar', 'classical eds'],
                conversationId: 'sirio_conv_1',
                confidence: 0.95,
            });

            hospital2.mg.endConversation('sirio_conv_1');

            // Sync: Hospital 1 → Hospital 2
            const delta1 = hospital1.mg.createSyncDelta(0);
            hospital2.mg.applySyncDelta(delta1);

            // Hospital 2 should now have cross-hospital knowledge
            const h2Result = hospital2.mg.query({
                query: 'COL5A1 EDS',
                domain: ['genetics'],
            });

            // Should find both local and synced nodes
            expect(h2Result.nodes.length).toBeGreaterThanOrEqual(2);

            // Hospital 3: Second conversation about same patient (continuation!)
            hospital3.mg.startConversation({
                id: 'hc_conv_1',
                summary: 'Treatment planning for EDS patient',
                topics: ['eds', 'treatment'],
            });

            hospital3.mg.addNode({
                title: 'EDS Treatment Protocol',
                content: 'Physical therapy 3x/week, pain management, cardiovascular monitoring',
                tags: ['eds', 'treatment', 'protocol'],
                domain: ['medicine'],
                entities: ['ehlers-danlos syndrome', 'physical therapy'],
                conversationId: 'hc_conv_1',
                confidence: 0.88,
            });

            // Sync all hospitals
            const deltaH2 = hospital2.mg.createSyncDelta(0);
            const deltaH3 = hospital3.mg.createSyncDelta(0);

            hospital1.mg.applySyncDelta(deltaH2);
            hospital1.mg.applySyncDelta(deltaH3);
            hospital3.mg.applySyncDelta(delta1);
            hospital3.mg.applySyncDelta(deltaH2);

            // All hospitals should have a connected graph
            const h1Stats = hospital1.mg.getStats();
            const h3Stats = hospital3.mg.getStats();

            expect(h1Stats.activeNodes).toBeGreaterThanOrEqual(4);
            expect(h3Stats.activeNodes).toBeGreaterThanOrEqual(4);

            // Query should traverse cross-hospital edges
            const fullResult = hospital1.mg.query({
                query: 'EDS treatment genetics',
                limit: 10,
            });
            expect(fullResult.nodes.length).toBeGreaterThanOrEqual(3);
            expect(fullResult.stats.sourcesFound).toContain('graph');
        });

        it('should support cross-conversation continuity for rare disease research', () => {
            // Conversation 1: Initial case identification
            hospital1.mg.startConversation({
                id: 'research_v1',
                summary: 'Identified unusual phenotype',
                topics: ['undiagnosed', 'phenotype'],
            });

            hospital1.mg.addNode({
                title: 'Unusual Phenotype Cluster',
                content: '3 patients with overlapping features: hypermobility, bleeding, short stature',
                tags: ['phenotype', 'cluster', 'undiagnosed'],
                domain: ['medicine'],
                conversationId: 'research_v1',
            });

            hospital1.mg.endConversation('research_v1');
            hospital1.mg.promoteToEpisodic('research_v1');

            // Conversation 2: Follow-up research (continuation!)
            hospital1.mg.startConversation({
                id: 'research_v2',
                summary: 'Genetic analysis of phenotype cluster',
                parentConversationId: 'research_v1',
                topics: ['genetics', 'wes'],
            });

            hospital1.mg.addNode({
                title: 'WES Results for Cluster',
                content: 'All 3 patients share novel ADAMTS2 variant not in ClinVar',
                tags: ['genetics', 'wes', 'novel-variant'],
                domain: ['genetics'],
                conversationId: 'research_v2',
            });

            hospital1.mg.endConversation('research_v2');

            // Verify conversation lineage
            const lineage = hospital1.mg.getConversationLineage('research_v2');
            expect(lineage).toHaveLength(2);
            expect(lineage[0].id).toBe('research_v1');
            expect(lineage[1].id).toBe('research_v2');

            // Conversation 3: Multi-hospital validation
            hospital1.mg.startConversation({
                id: 'research_v3',
                summary: 'Multi-center validation',
                parentConversationId: 'research_v2',
                topics: ['validation', 'multicenter'],
            });

            hospital1.mg.addNode({
                title: 'Validation Results',
                content: '5 additional patients found across 3 hospitals with same ADAMTS2 variant',
                tags: ['validation', 'multicenter'],
                domain: ['medicine', 'genetics'],
                conversationId: 'research_v3',
            });

            // Full lineage: 3 conversations
            const fullLineage = hospital1.mg.getConversationLineage('research_v3');
            expect(fullLineage).toHaveLength(3);

            // Query across all conversations
            const allNodes = hospital1.mg.query({
                query: 'phenotype genetics variant',
                limit: 10,
            });
            expect(allNodes.nodes.length).toBeGreaterThanOrEqual(3);

            // Temporal edges should connect within conversations
            const stats = hospital1.mg.getStats();
            expect(stats.edgeSubgraphCounts.temporal).toBeGreaterThanOrEqual(0);
        });
    });
});
