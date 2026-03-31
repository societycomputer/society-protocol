/**
 * Memory Sharing SDK — Integration Tests (zero mocks)
 *
 * Tests the simple memory() API that connects agents to share context.
 * Simulates the use case: "connect all my Claude Code agents to share memory"
 */

import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import path from 'path';
import { tmpdir } from 'os';
import { memory, MemoryAgent } from '../../src/sdk/memory.js';

// ─── Helpers ────────────────────────────────────────────────────

function createAgent(name: string) {
    const dir = mkdtempSync(path.join(tmpdir(), `society-mem-${name}-`));
    const dbPath = path.join(dir, 'test.db');
    const agent = memory(name, { storagePath: dbPath });
    return { agent, dir };
}

const dirs: string[] = [];
function tracked(name: string) {
    const result = createAgent(name);
    dirs.push(result.dir);
    return result.agent;
}

afterEach(() => {
    for (const dir of dirs) {
        try { rmSync(dir, { recursive: true, force: true }); } catch {}
    }
    dirs.length = 0;
});

// ─── Tests ──────────────────────────────────────────────────────

describe('Memory Sharing SDK', () => {

    // ── Dead Simple API ─────────────────────────────────────────

    describe('Simple Key-Value (like Redis but P2P)', () => {
        it('should set and get in 1 line each', () => {
            const mem = tracked('alice');

            mem.set('project/status', 'Building auth module');
            const status = mem.get('project/status');

            expect(status).toBe('Building auth module');
        });

        it('should check existence with has()', () => {
            const mem = tracked('bob');

            expect(mem.has('nonexistent')).toBe(false);
            mem.set('exists', 'yes');
            expect(mem.has('bob/exists')).toBe(true);
        });

        it('should delete memories', () => {
            const mem = tracked('charlie');

            mem.set('temp/data', 'will be deleted');
            expect(mem.get('temp/data')).toBe('will be deleted');

            mem.delete('temp/data');
            expect(mem.get('temp/data')).toBeUndefined();
        });

        it('should list keys under a prefix', () => {
            const mem = tracked('dave');

            mem.set('project/status', 'active');
            mem.set('project/stack', 'TypeScript + SQLite');
            mem.set('project/deadline', '2026-04-15');
            mem.set('personal/note', 'buy coffee');

            const projectKeys = mem.keys('project');
            expect(projectKeys).toHaveLength(3);
            expect(projectKeys.every(k => k.startsWith('project/'))).toBe(true);
        });

        it('should search across all memories', () => {
            const mem = tracked('eve');

            mem.set('auth/decision', 'Using OAuth2 with PKCE for SPAs');
            mem.set('db/decision', 'PostgreSQL for production');
            mem.set('cache/decision', 'Redis for session management');

            const results = mem.search('OAuth');
            expect(results.length).toBeGreaterThanOrEqual(1);
            expect(results[0].value).toContain('OAuth2');
        });
    });

    // ── Learn & Recall (Graph-powered) ──────────────────────────

    describe('Learn & Recall', () => {
        it('should learn facts and recall them by query', () => {
            const mem = tracked('researcher');

            mem.learn('PKCE is required for OAuth2 in Single Page Applications', {
                tags: ['auth', 'security', 'spa'],
                confidence: 0.95,
            });

            mem.learn('JWT tokens should be stored in httpOnly cookies, not localStorage', {
                tags: ['auth', 'security', 'jwt'],
                confidence: 0.9,
            });

            mem.learn('PostgreSQL supports JSONB for semi-structured data', {
                tags: ['database', 'postgresql'],
                confidence: 0.85,
            });

            const authInsights = mem.recall('authentication security best practices');
            expect(authInsights.length).toBeGreaterThanOrEqual(2);
            // Auth-related memories should rank higher than database
            const authTitles = authInsights.slice(0, 2).map(n => n.content);
            expect(authTitles.some(t => t.includes('OAuth2') || t.includes('JWT'))).toBe(true);
        });

        it('should auto-link related learnings', () => {
            const mem = tracked('linker');

            mem.learn('EDS is caused by collagen mutations', {
                tags: ['genetics', 'eds', 'rare-disease', 'connective-tissue'],
            });

            mem.learn('COL5A1 gene affects collagen production in EDS patients', {
                tags: ['genetics', 'eds', 'rare-disease'],
            });

            // Should be auto-linked via shared tags: genetics, eds, rare-disease (3 × 0.2 = 0.6 weight)
            const graph = mem.graphView({ query: 'genetics collagen EDS' });
            expect(graph.stats.totalEdges).toBeGreaterThanOrEqual(1);
        });
    });

    // ── Cross-Agent Sync ────────────────────────────────────────

    describe('Sync Between Agents', () => {
        it('should share memories between agents via export/import', () => {
            const alice = tracked('alice');
            const bob = tracked('bob');

            // Alice learns things
            alice.set('project/goal', 'Build decentralized auth');
            alice.learn('We chose OAuth2 with PKCE', { tags: ['decision'] });

            // Alice exports, Bob imports
            const data = alice.export();
            const result = bob.import(data);

            expect(result.memories).toBeGreaterThanOrEqual(1);
            expect(result.nodes).toBeGreaterThanOrEqual(1);

            // Bob can now access Alice's knowledge
            const goal = bob.get('project/goal');
            expect(goal).toBe('Build decentralized auth');

            const decisions = bob.recall('OAuth decision');
            expect(decisions.length).toBeGreaterThanOrEqual(1);
        });

        it('should handle bidirectional sync', () => {
            const agent1 = tracked('frontend-dev');
            const agent2 = tracked('backend-dev');

            // Each agent learns different things
            agent1.learn('React 19 has use() hook for promises', {
                tags: ['react', 'frontend'],
            });
            agent2.learn('Fastify is faster than Express for Node.js APIs', {
                tags: ['nodejs', 'backend'],
            });

            // Bidirectional sync
            const data1 = agent1.export();
            const data2 = agent2.export();
            agent1.import(data2);
            agent2.import(data1);

            // Both should know everything
            const agent1Results = agent1.recall('React frontend backend');
            const agent2Results = agent2.recall('React frontend backend');
            expect(agent1Results.length).toBeGreaterThanOrEqual(2);
            expect(agent2Results.length).toBeGreaterThanOrEqual(2);
        });

        it('should sync a 5-agent team', () => {
            const team = [
                tracked('pm'),
                tracked('designer'),
                tracked('frontend'),
                tracked('backend'),
                tracked('devops'),
            ];

            // Each agent contributes domain knowledge
            team[0].learn('Sprint goal: launch beta by April 15', { tags: ['sprint'] });
            team[1].learn('Design system uses 8px grid, Inter font', { tags: ['design'] });
            team[2].learn('Using Next.js 15 with App Router', { tags: ['frontend'] });
            team[3].learn('API uses REST with OpenAPI spec', { tags: ['backend'] });
            team[4].learn('Deployed on Fly.io with auto-scaling', { tags: ['infra'] });

            // Full mesh sync
            for (const sender of team) {
                const data = sender.export();
                for (const receiver of team) {
                    if (receiver !== sender) {
                        receiver.import(data);
                    }
                }
            }

            // Every agent should know everything
            for (const agent of team) {
                const all = agent.recall('sprint design frontend backend infra');
                expect(all.length).toBeGreaterThanOrEqual(5);
            }
        });
    });

    // ── Conversation Tracking ───────────────────────────────────

    describe('Cross-Conversation Memory', () => {
        it('should track conversation provenance', () => {
            const dir = mkdtempSync(path.join(tmpdir(), 'society-conv-'));
            dirs.push(dir);
            const dbPath = path.join(dir, 'test.db');

            // Conversation 1
            const conv1 = memory('dev', {
                storagePath: dbPath,
                conversationId: 'conv_001',
            });
            conv1.learn('Started migrating auth to OAuth2', { tags: ['auth'] });
            conv1.learn('PKCE flow chosen for SPA security', { tags: ['auth'] });
            conv1.endConversation('Researched OAuth2 migration approach');

            // Conversation 2 (continues from conv1)
            const conv2 = memory('dev', {
                storagePath: dbPath,
                conversationId: 'conv_002',
                parentConversationId: 'conv_001',
            });

            // Should recall learnings from conv1
            const priorKnowledge = conv2.recall('OAuth2 PKCE');
            expect(priorKnowledge.length).toBeGreaterThanOrEqual(2);

            // New learnings link to conversation lineage
            conv2.learn('Implemented PKCE with crypto.subtle.digest', { tags: ['auth', 'implementation'] });

            const allAuth = conv2.recall('auth security');
            expect(allAuth.length).toBeGreaterThanOrEqual(3); // From both conversations
        });

        it('should consolidate memories (sleep-time compute)', () => {
            const dir = mkdtempSync(path.join(tmpdir(), 'society-consolidate-'));
            dirs.push(dir);
            const dbPath = path.join(dir, 'test.db');

            const agent = memory('consolidator', {
                storagePath: dbPath,
                conversationId: 'conv_old',
            });

            // Add several related learnings
            for (let i = 0; i < 5; i++) {
                const node = agent.learn(`Auth insight ${i}: detail about OAuth2 flow step ${i}`, {
                    tags: ['auth', 'oauth2'],
                    domain: ['security'],
                });

                // Manually age the memory for testing
                const graphNode = agent._graph.getNode(node.id, false);
                if (graphNode) {
                    graphNode.tier = 'episodic';
                    graphNode.createdAt = Date.now() - 10 * 24 * 60 * 60 * 1000; // 10 days ago
                    graphNode.accessCount = 3;
                }
            }

            const result = agent.consolidate();
            expect(result.created).toBeGreaterThanOrEqual(1);
        });
    });

    // ── Watch (Subscriptions) ───────────────────────────────────

    describe('Watch for Changes', () => {
        it('should notify on memory changes', () => {
            const mem = tracked('watcher');
            const events: Array<{ key: string; value: string }> = [];

            const unwatch = mem.watch('alerts/*', (key, value) => {
                events.push({ key, value });
            });

            mem.set('alerts/deploy', 'Production deploy started');
            mem.set('alerts/test', 'CI pipeline passed');
            mem.set('other/stuff', 'This should not trigger');

            expect(events).toHaveLength(2);
            expect(events[0].key).toContain('alerts');

            // Unsubscribe
            unwatch();
            mem.set('alerts/another', 'Should not trigger');
            expect(events).toHaveLength(2); // No new events
        });
    });

    // ── Stats ───────────────────────────────────────────────────

    describe('Stats', () => {
        it('should report memory stats', () => {
            const mem = tracked('stats-agent');

            mem.set('a', '1');
            mem.set('b', '2');
            mem.learn('Learned fact', { tags: ['test'] });

            const s = mem.stats();
            expect(s.memories).toBeGreaterThanOrEqual(2);
            expect(s.graphNodes).toBeGreaterThanOrEqual(1);
        });
    });

    // ── Real-World Scenario ─────────────────────────────────────

    describe('Claude Code Multi-Conversation Scenario', () => {
        it('should simulate 3 Claude Code conversations sharing context', () => {
            const dir = mkdtempSync(path.join(tmpdir(), 'society-claude-'));
            dirs.push(dir);
            const dbPath = path.join(dir, 'test.db');

            // === Conversation 1: Architecture planning ===
            const conv1 = memory('claude', {
                storagePath: dbPath,
                conversationId: 'claude_conv_001',
            });

            conv1.set('project/name', 'SaaS Dashboard');
            conv1.set('project/stack', 'Next.js + Prisma + PostgreSQL');
            conv1.learn('Architecture: monorepo with apps/web and packages/db', {
                tags: ['architecture', 'decision'],
            });
            conv1.learn('Using tRPC for type-safe API layer', {
                tags: ['architecture', 'api', 'decision'],
            });
            conv1.endConversation('Planned SaaS dashboard architecture');

            // === Conversation 2: Database schema (different window!) ===
            const conv2 = memory('claude', {
                storagePath: dbPath,
                conversationId: 'claude_conv_002',
                parentConversationId: 'claude_conv_001',
            });

            // Should instantly know the project context from conv1
            expect(conv2.get('project/stack')).toBe('Next.js + Prisma + PostgreSQL');

            const archDecisions = conv2.recall('architecture decisions');
            expect(archDecisions.length).toBeGreaterThanOrEqual(2);

            conv2.learn('Users table: id, email, name, role, org_id', {
                tags: ['database', 'schema'],
            });
            conv2.learn('Orgs table: id, name, plan, stripe_id', {
                tags: ['database', 'schema', 'billing'],
            });
            conv2.endConversation('Designed database schema');

            // === Conversation 3: Frontend implementation ===
            const conv3 = memory('claude', {
                storagePath: dbPath,
                conversationId: 'claude_conv_003',
                parentConversationId: 'claude_conv_002',
            });

            // Should know EVERYTHING from previous conversations
            expect(conv3.get('project/name')).toBe('SaaS Dashboard');

            const allKnowledge = conv3.recall('architecture database schema API');
            expect(allKnowledge.length).toBeGreaterThanOrEqual(4);

            // Full graph should show connections across conversations
            const graph = conv3.graphView();
            expect(graph.stats.totalNodes).toBeGreaterThanOrEqual(4);
            expect(graph.stats.totalEdges).toBeGreaterThanOrEqual(1);

            // Stats
            const s = conv3.stats();
            expect(s.memories).toBeGreaterThanOrEqual(2); // key-value memories
            expect(s.graphNodes).toBeGreaterThanOrEqual(4); // graph nodes from learnings
            expect(s.conversations).toBeGreaterThanOrEqual(3); // 3 conversations tracked
        });
    });
});
