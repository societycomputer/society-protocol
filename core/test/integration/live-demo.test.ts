/**
 * LIVE DEMO: 3 Claude Code conversations sharing memory in real-time
 */

import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import path from 'path';
import { tmpdir } from 'os';
import { memory } from '../../src/sdk/memory.js';

describe('🧠 Society Memory — Live Demo', () => {
    it('3 Claude Code conversations sharing memory', () => {
        const dir = mkdtempSync(path.join(tmpdir(), 'society-demo-'));
        const DB = path.join(dir, 'shared.db');

        console.log('\n╔══════════════════════════════════════════════════════╗');
        console.log('║  Society Protocol — Cross-Conversation Memory Demo  ║');
        console.log('╚══════════════════════════════════════════════════════╝\n');

        // ─── CONVERSA 1: Planejamento de arquitetura ─────────
        console.log('━━━ Conversa 1: Planejamento de Arquitetura ━━━');

        const conv1 = memory('claude', { storagePath: DB, conversationId: 'conv_001' });

        conv1.set('project/name', 'RarasNet');
        conv1.set('project/stack', 'Society Protocol + Next.js + SQLite');
        conv1.set('project/mission', 'Rede P2P de hospitais para doenças raras');

        conv1.learn('Arquitetura: cada hospital é um nó P2P com agentes especializados', {
            tags: ['architecture', 'p2p', 'hospital'],
            domain: ['medicine', 'tech'],
            confidence: 0.95,
        });
        conv1.learn('Ehlers-Danlos Syndrome: usar COL5A1 como biomarcador principal', {
            tags: ['eds', 'genetics', 'biomarker'],
            domain: ['medicine', 'genetics'],
            confidence: 0.9,
        });
        conv1.learn('Shared memory permite que hospitais compartilhem diagnósticos em tempo real', {
            tags: ['architecture', 'shared-memory', 'diagnosis'],
            domain: ['medicine', 'tech'],
            confidence: 0.92,
        });

        conv1.endConversation('Definida arquitetura P2P para RarasNet com shared memory');
        const stats1 = conv1.stats();
        console.log(`  ✅ Guardou: ${stats1.memories} memories, ${stats1.graphNodes} nodes no grafo`);
        console.log(`  ✅ set project/name = "RarasNet"`);
        console.log(`  ✅ Aprendeu 3 fatos sobre arquitetura e genética\n`);

        // ─── CONVERSA 2: Implementação (outra thread!) ───────
        console.log('━━━ Conversa 2: Implementação Técnica (OUTRA THREAD) ━━━');

        const conv2 = memory('claude', {
            storagePath: DB,
            conversationId: 'conv_002',
            parentConversationId: 'conv_001',
        });

        // MAGIA: conv2 já sabe tudo que conv1 sabia!
        const projectName = conv2.get('project/name');
        const stack = conv2.get('project/stack');
        console.log(`  🔗 Lembra projeto: "${projectName}"`);
        console.log(`  🔗 Lembra stack: "${stack}"`);
        expect(projectName).toBe('RarasNet');
        expect(stack).toBe('Society Protocol + Next.js + SQLite');

        // Recall inteligente do que foi aprendido na conv1
        const archKnowledge = conv2.recall('arquitetura P2P hospital');
        console.log(`  🧠 Recall "arquitetura P2P hospital": ${archKnowledge.length} resultados`);
        for (const m of archKnowledge.slice(0, 3)) {
            console.log(`     → [score ${m.score.toFixed(2)}] ${m.content.slice(0, 65)}...`);
        }
        expect(archKnowledge.length).toBeGreaterThanOrEqual(2);

        // Aprende coisas novas
        conv2.learn('GossipSub para propagar diagnósticos entre hospitais', {
            tags: ['p2p', 'gossipsub', 'implementation', 'hospital'],
            domain: ['tech'],
            confidence: 0.88,
        });
        conv2.learn('COL5A1 variant c.1234G>A encontrada em 3 pacientes no Einstein', {
            tags: ['eds', 'genetics', 'col5a1', 'einstein'],
            domain: ['medicine', 'genetics'],
            confidence: 0.93,
        });
        conv2.learn('CRDT vector clocks garantem convergência sem conflitos entre hospitais', {
            tags: ['crdt', 'architecture', 'sync', 'hospital'],
            domain: ['tech'],
            confidence: 0.95,
        });

        conv2.endConversation('Implementação: GossipSub + CRDT para sync');
        const stats2 = conv2.stats();
        console.log(`  ✅ Total acumulado: ${stats2.graphNodes} nodes, ${stats2.graphEdges} edges, ${stats2.conversations} conversas\n`);

        // ─── CONVERSA 3: Análise (mais uma thread!) ──────────
        console.log('━━━ Conversa 3: Análise de Dados (MAIS OUTRA THREAD) ━━━');

        const conv3 = memory('claude', {
            storagePath: DB,
            conversationId: 'conv_003',
            parentConversationId: 'conv_002',
        });

        // Sabe TUDO!
        console.log(`  🔗 Projeto: ${conv3.get('project/name')}`);
        console.log(`  🔗 Missão: ${conv3.get('project/mission')}`);
        expect(conv3.get('project/name')).toBe('RarasNet');

        // Recall profundo — busca no grafo completo das 3 conversas
        const geneticsKnowledge = conv3.recall('COL5A1 EDS genética biomarcador');
        console.log(`  🧠 Recall "COL5A1 EDS genética": ${geneticsKnowledge.length} resultados`);
        for (const m of geneticsKnowledge.slice(0, 4)) {
            console.log(`     → [score ${m.score.toFixed(2)}] ${m.content.slice(0, 65)}...`);
        }
        expect(geneticsKnowledge.length).toBeGreaterThanOrEqual(2);

        // Busca textual
        const edsResults = conv3.search('EDS');
        console.log(`  🔍 Search "EDS": ${edsResults.length} memories encontradas`);

        // Todas as decisões técnicas
        const techKnowledge = conv3.recall('architecture CRDT GossipSub implementation');
        console.log(`  🧠 Recall "architecture": ${techKnowledge.length} resultados`);
        for (const m of techKnowledge.slice(0, 3)) {
            console.log(`     → [score ${m.score.toFixed(2)}] ${m.content.slice(0, 65)}...`);
        }

        // Grafo final
        const graph = conv3.graphView({ limit: 50 });
        console.log(`\n  📊 Knowledge Graph Final:`);
        console.log(`     Nodes: ${graph.stats.totalNodes}`);
        console.log(`     Edges: ${graph.stats.totalEdges}`);
        console.log(`     Tiers: working=${graph.stats.tiers.working} episodic=${graph.stats.tiers.episodic} semantic=${graph.stats.tiers.semantic}`);

        // Tipos de conexão
        const edgeTypes = new Map<string, number>();
        for (const e of graph.edges) {
            edgeTypes.set(e.type, (edgeTypes.get(e.type) || 0) + 1);
        }
        if (edgeTypes.size > 0) {
            console.log(`     Conexões:`);
            for (const [type, count] of edgeTypes) {
                console.log(`       → ${type}: ${count}`);
            }
        }

        // Stats finais
        const finalStats = conv3.stats();
        console.log(`\n  📈 Stats Finais:`);
        console.log(`     Memories (key-value): ${finalStats.memories}`);
        console.log(`     Graph Nodes: ${finalStats.graphNodes}`);
        console.log(`     Graph Edges: ${finalStats.graphEdges}`);
        console.log(`     Conversations: ${finalStats.conversations}`);

        console.log('\n╔══════════════════════════════════════════════════════╗');
        console.log('║  ✅ 3 conversas, memória compartilhada total!        ║');
        console.log('║  Cada thread lembra tudo das anteriores.             ║');
        console.log('║  Auto-link via grafo. PageRank no recall.            ║');
        console.log('║  Zero servidor central. Tudo local + CRDT.           ║');
        console.log('╚══════════════════════════════════════════════════════╝');

        expect(finalStats.conversations).toBeGreaterThanOrEqual(3);
        expect(finalStats.graphNodes).toBeGreaterThanOrEqual(6);

        rmSync(dir, { recursive: true, force: true });
    });
});
