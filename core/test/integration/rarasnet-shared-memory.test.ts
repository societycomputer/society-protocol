/**
 * RarasNet Shared Memory Network — Real Integration Test
 *
 * Simulates a rare disease diagnostic network where hospitals
 * share knowledge through the SharedMemoryNetwork.
 *
 * NO MOCKS. Real Storage, real Identity, real CRDT sync.
 *
 * Scenario: 5 hospitals collaborate to diagnose 2 rare disease cases:
 * 1. Ehlers-Danlos Syndrome (Vascular Type) — genetics + cardiology + pathology
 * 2. Gaucher Disease Type 1 — pediatrics + hematology + metabolic
 *
 * Tests:
 * - Multi-hospital knowledge sharing via CRDT
 * - Cross-specialty attestation and verification
 * - Namespace-based case organization
 * - Subscription-driven reactive coordination
 * - CoC chain distillation into shared memory
 * - Federation-wide knowledge convergence
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { tmpdir } from 'os';
import { mkdtempSync, rmSync } from 'fs';
import path from 'path';
import { Storage } from '../../src/storage.js';
import { generateIdentity } from '../../src/identity.js';
import { SharedMemoryNetwork } from '../../src/shared-memory.js';
import type { SharedMemory, SharedMemoryDelta, MemorySubscription } from '../../src/shared-memory.js';

// ─── Hospital Node Factory ──────────────────────────────────────

interface HospitalNode {
    name: string;
    specialty: string;
    city: string;
    storage: Storage;
    identity: ReturnType<typeof generateIdentity>;
    smn: SharedMemoryNetwork;
    dir: string;
    receivedNotifications: Array<{ memory: SharedMemory; action: string }>;
    subscriptions: MemorySubscription[];
}

function createHospital(name: string, specialty: string, city: string): HospitalNode {
    const dir = mkdtempSync(path.join(tmpdir(), `raras-${name.toLowerCase().replace(/\s+/g, '-')}-`));
    const dbPath = path.join(dir, 'hospital.db');
    const storage = new Storage({ dbPath });
    const identity = generateIdentity(name);
    storage.saveIdentity(
        identity.did,
        Buffer.from(identity.privateKey).toString('hex'),
        Buffer.from(identity.publicKey).toString('hex'),
        name,
    );

    const smn = new SharedMemoryNetwork(storage, identity, {
        attestationQuorum: 2,
        autoDistillCoC: true,
    });

    return {
        name,
        specialty,
        city,
        storage,
        identity,
        smn,
        dir,
        receivedNotifications: [],
        subscriptions: [],
    };
}

/**
 * Simulate P2P gossip by creating sync deltas and applying them to all peers.
 * In production, this would go through GossipSub.
 */
function gossipSync(sender: HospitalNode, receivers: HospitalNode[], since = 0) {
    const delta = sender.smn.createSyncDelta(since);
    const bytes = sender.smn.serializeDelta(delta);

    for (const receiver of receivers) {
        const received = receiver.smn.deserializeDelta(bytes);
        receiver.smn.applySyncDelta(received);
    }
}

/**
 * Full mesh sync — every node syncs with every other node.
 */
function fullMeshSync(hospitals: HospitalNode[], since = 0) {
    for (const sender of hospitals) {
        const others = hospitals.filter(h => h !== sender);
        gossipSync(sender, others, since);
    }
}

// ─── Test Suite ─────────────────────────────────────────────────

describe('RarasNet Shared Memory Network — Real Integration', () => {
    let hospitals: HospitalNode[];

    beforeEach(() => {
        hospitals = [];
    });

    afterEach(() => {
        for (const h of hospitals) {
            try { rmSync(h.dir, { recursive: true, force: true }); } catch {}
        }
    });

    // ─── Case 1: Ehlers-Danlos Syndrome ────────────────────────

    describe('Case 1: Ehlers-Danlos Syndrome (Vascular Type)', () => {
        it('should share diagnostic findings across 3 hospitals', () => {
            const genetics = createHospital('H. Genética São Paulo', 'genetics', 'São Paulo');
            const cardio = createHospital('Inst. Cardio Raro', 'cardiology', 'Rio de Janeiro');
            const patho = createHospital('Lab Patologia Rara', 'pathology', 'Curitiba');
            hospitals = [genetics, cardio, patho];

            // Step 1: Genetics publishes initial case
            genetics.smn.put('rarasnet/cases/eds-vascular-001', 'presentation', JSON.stringify({
                patient: { age: 28, sex: 'F', id: 'RARAS-2026-001' },
                symptoms: ['joint hypermobility', 'translucent skin', 'easy bruising'],
                familyHistory: 'Mother deceased at 35 (aortic dissection)',
                suspectedDiagnosis: 'Vascular Ehlers-Danlos Syndrome (vEDS)',
            }), {
                contentType: 'json',
                tags: ['rare-disease', 'EDS', 'vascular', 'genetics', 'case-presentation'],
                domain: ['medicine', 'genetics', 'connective-tissue'],
                confidence: 0.7,
                description: 'Initial case presentation: 28F suspected vascular EDS',
            });

            genetics.smn.put('rarasnet/cases/eds-vascular-001/genetics', 'wes-result', JSON.stringify({
                test: 'Whole Exome Sequencing',
                gene: 'COL3A1',
                variant: 'c.1662+1G>A',
                classification: 'Pathogenic (Class 5)',
                zygosity: 'Heterozygous',
                inheritance: 'Autosomal Dominant',
                database: 'ClinVar: RCV000012345',
            }), {
                contentType: 'json',
                tags: ['WES', 'COL3A1', 'pathogenic-variant', 'genetic-testing'],
                domain: ['genetics', 'molecular-diagnostics'],
                confidence: 0.95,
                description: 'WES identifies pathogenic COL3A1 variant c.1662+1G>A',
            });

            // Gossip to all hospitals
            gossipSync(genetics, [cardio, patho]);

            // Step 2: Cardiology performs cardiac assessment
            cardio.smn.put('rarasnet/cases/eds-vascular-001/cardiology', 'echo-results', JSON.stringify({
                test: 'Transthoracic Echocardiography',
                findings: {
                    aorticRoot: '4.2 cm (dilated for age/BSA)',
                    mitralValve: 'Mild prolapse',
                    lvEF: '62%',
                    pericardium: 'Normal',
                },
                interpretation: 'Significant aortic root dilation consistent with vEDS vascular phenotype',
                recommendation: 'CT angiography of aorta, annual surveillance',
            }), {
                contentType: 'json',
                tags: ['echocardiography', 'aortic-dilation', 'cardiac-assessment'],
                domain: ['cardiology', 'imaging'],
                confidence: 0.9,
                description: 'Echo shows aortic root dilation 4.2cm consistent with vEDS',
            });

            cardio.smn.put('rarasnet/cases/eds-vascular-001/cardiology', 'cta-results', JSON.stringify({
                test: 'CT Angiography Aorta',
                findings: {
                    ascendingAorta: '4.2 cm',
                    aorticArch: 'Normal caliber',
                    descendingAorta: 'Normal',
                    iliacArteries: 'Bilateral mild ectasia',
                },
                aneurysm: false,
                dissection: false,
                recommendation: 'Beta-blocker therapy, avoid contact sports, genetic counseling',
            }), {
                contentType: 'json',
                tags: ['CTA', 'aorta', 'vascular-imaging'],
                domain: ['cardiology', 'vascular-medicine'],
                confidence: 0.92,
                description: 'CTA shows aortic dilation without dissection, bilateral iliac ectasia',
            });

            gossipSync(cardio, [genetics, patho]);

            // Step 3: Pathology confirms with skin biopsy
            patho.smn.put('rarasnet/cases/eds-vascular-001/pathology', 'skin-biopsy', JSON.stringify({
                test: 'Skin Biopsy with Electron Microscopy',
                findings: {
                    dermis: 'Markedly thin (0.3mm vs normal 1-2mm)',
                    collagen: 'Irregular fiber diameter, sparse cross-linking',
                    elasticFibers: 'Fragmented',
                    electronMicroscopy: 'Dilated rough ER in fibroblasts, reduced Type III collagen',
                },
                interpretation: 'Consistent with vascular EDS (reduced/abnormal Type III collagen)',
            }), {
                contentType: 'json',
                tags: ['skin-biopsy', 'electron-microscopy', 'collagen-analysis'],
                domain: ['pathology', 'dermatopathology'],
                confidence: 0.93,
                description: 'Skin biopsy confirms reduced Type III collagen consistent with vEDS',
            });

            gossipSync(patho, [genetics, cardio]);

            // Verify all hospitals converged
            for (const h of hospitals) {
                const caseMemories = h.smn.list('rarasnet/cases/eds-vascular-001');
                expect(caseMemories.length).toBeGreaterThanOrEqual(5);
            }

            // Step 4: Cross-specialty attestation
            // Cardio confirms genetics finding
            const geneticsFindings = cardio.smn.search({
                namespace: 'rarasnet/cases/eds-vascular-001/genetics',
            });
            const wesResult = geneticsFindings.memories.find(m => m.key === 'wes-result');
            expect(wesResult).toBeDefined();
            cardio.smn.attest(wesResult!.id, 'confirm', {
                confidence: 0.95,
                name: 'Inst. Cardio Raro',
            });

            // Pathology also confirms genetics
            const pathGeneticsFindings = patho.smn.search({
                namespace: 'rarasnet/cases/eds-vascular-001/genetics',
            });
            const pathWes = pathGeneticsFindings.memories.find(m => m.key === 'wes-result');
            patho.smn.attest(pathWes!.id, 'confirm', {
                confidence: 0.9,
                name: 'Lab Patologia Rara',
            });

            // Sync attestations
            fullMeshSync(hospitals);

            // Genetics should see verified status with 2 attestations
            const verifiedWes = genetics.smn.search({
                namespace: 'rarasnet/cases/eds-vascular-001/genetics',
                query: 'wes-result',
            });
            expect(verifiedWes.memories).toHaveLength(1);
            expect(verifiedWes.memories[0].attestations.length).toBeGreaterThanOrEqual(2);
            expect(verifiedWes.memories[0].confidence).toBeGreaterThan(0.95);
        });

        it('should distill CoC chain into shared knowledge', () => {
            const orchestrator = createHospital('Orchestrator', 'coordination', 'Global');
            hospitals = [orchestrator];

            const memories = orchestrator.smn.distillChain(
                'chain_eds_001',
                'Diagnose and manage vascular EDS case RARAS-2026-001',
                'rarasnet/cases/eds-vascular-001/diagnosis',
                [
                    {
                        title: 'Genetic Testing',
                        memo: 'Whole exome sequencing identified pathogenic heterozygous variant c.1662+1G>A in COL3A1 gene, classified as Pathogenic (Class 5) per ACMG guidelines.',
                        assigneeDid: 'did:key:z6Mk-geneticist',
                        status: 'completed',
                    },
                    {
                        title: 'Cardiac Assessment',
                        memo: 'Echocardiography revealed aortic root dilation (4.2cm). CTA confirmed ascending aortic dilation without dissection. Bilateral iliac ectasia noted.',
                        assigneeDid: 'did:key:z6Mk-cardiologist',
                        status: 'merged',
                    },
                    {
                        title: 'Histopathology',
                        memo: 'Skin biopsy with electron microscopy showed thin dermis (0.3mm), irregular collagen fibers, and reduced Type III collagen. Consistent with vEDS.',
                        assigneeDid: 'did:key:z6Mk-pathologist',
                        status: 'completed',
                    },
                    {
                        title: 'Treatment Plan',
                        memo: 'Initiated celiprolol 200mg BID. Avoid invasive procedures when possible. Annual vascular surveillance. Genetic counseling for family.',
                        assigneeDid: 'did:key:z6Mk-coordinator',
                        status: 'completed',
                    },
                ],
            );

            expect(memories.length).toBeGreaterThanOrEqual(4); // 1 outcome + 4 step findings

            // Verify searchability
            const allDiagnosis = orchestrator.smn.list('rarasnet/cases/eds-vascular-001/diagnosis');
            expect(allDiagnosis.length).toBeGreaterThanOrEqual(4);

            // Search for specific findings
            const geneticFindings = orchestrator.smn.search({
                query: 'COL3A1',
            });
            expect(geneticFindings.total).toBeGreaterThanOrEqual(1);
        });
    });

    // ─── Case 2: Gaucher Disease ───────────────────────────────

    describe('Case 2: Gaucher Disease Type 1', () => {
        it('should enable multi-hospital diagnostic collaboration', () => {
            const pediatrics = createHospital('H. Pediátrico', 'pediatrics', 'Buenos Aires');
            const hemato = createHospital('Centro Hematologia', 'hematology', 'Madrid');
            const metabolic = createHospital('H. Metabólico', 'metabolic', 'Berlin');
            hospitals = [pediatrics, hemato, metabolic];

            // Pediatrics presents case
            pediatrics.smn.put('rarasnet/cases/gaucher-001', 'presentation', JSON.stringify({
                patient: { age: 5, sex: 'M', id: 'RARAS-2026-002' },
                symptoms: ['hepatosplenomegaly', 'pancytopenia', 'bone pain', 'growth retardation'],
                labs: {
                    hemoglobin: '8.2 g/dL (low)',
                    platelets: '45,000/μL (low)',
                    WBC: '3,200/μL (low)',
                    ferritin: '890 ng/mL (elevated)',
                    ACE: '120 U/L (elevated)',
                },
                imaging: 'Massive splenomegaly (18cm), hepatomegaly',
                suspectedDiagnosis: 'Gaucher Disease',
            }), {
                contentType: 'json',
                tags: ['rare-disease', 'Gaucher', 'lysosomal-storage', 'pediatric'],
                domain: ['medicine', 'pediatrics', 'hematology'],
                confidence: 0.65,
                description: '5M boy with hepatosplenomegaly and pancytopenia, suspected Gaucher disease',
            });

            gossipSync(pediatrics, [hemato, metabolic]);

            // Hematology evaluates bone marrow
            hemato.smn.put('rarasnet/cases/gaucher-001/hematology', 'bone-marrow', JSON.stringify({
                test: 'Bone Marrow Aspiration & Biopsy',
                findings: {
                    gaucher_cells: 'Present (wrinkled tissue paper appearance)',
                    cellularity: '70% (hypercellular)',
                    iron_stores: 'Increased',
                    flow_cytometry: 'No monoclonal population',
                },
                interpretation: 'Gaucher cells identified. No evidence of malignancy.',
            }), {
                contentType: 'json',
                tags: ['bone-marrow', 'Gaucher-cells', 'hematology'],
                domain: ['hematology', 'pathology'],
                confidence: 0.88,
                description: 'Bone marrow shows characteristic Gaucher cells, no malignancy',
            });

            gossipSync(hemato, [pediatrics, metabolic]);

            // Metabolic confirms with enzyme assay
            metabolic.smn.put('rarasnet/cases/gaucher-001/metabolic', 'enzyme-assay', JSON.stringify({
                test: 'Beta-Glucocerebrosidase Enzyme Activity',
                method: 'Dried Blood Spot (DBS)',
                result: {
                    activity: '0.8 nmol/hr/mg protein',
                    normalRange: '10-45 nmol/hr/mg protein',
                    percentOfNormal: '~2%',
                },
                interpretation: 'Severely deficient enzyme activity confirms Gaucher disease',
            }), {
                contentType: 'json',
                tags: ['enzyme-assay', 'glucocerebrosidase', 'metabolic-testing'],
                domain: ['metabolic-medicine', 'biochemistry'],
                confidence: 0.96,
                description: 'Enzyme assay confirms Gaucher disease: 2% of normal GCase activity',
            });

            metabolic.smn.put('rarasnet/cases/gaucher-001/metabolic', 'genotype', JSON.stringify({
                test: 'GBA Gene Sequencing',
                variants: [
                    { allele: 1, variant: 'N370S (p.Asn409Ser)', classification: 'Pathogenic' },
                    { allele: 2, variant: 'L444P (p.Leu483Pro)', classification: 'Pathogenic' },
                ],
                genotype: 'N370S/L444P (compound heterozygous)',
                prediction: 'Type 1 Gaucher disease (non-neuronopathic). N370S protective against CNS involvement.',
            }), {
                contentType: 'json',
                tags: ['GBA', 'genotype', 'N370S', 'L444P'],
                domain: ['genetics', 'metabolic-medicine'],
                confidence: 0.97,
                description: 'GBA genotype N370S/L444P confirms Type 1 Gaucher disease',
            });

            gossipSync(metabolic, [pediatrics, hemato]);

            // Full mesh sync to ensure complete convergence
            fullMeshSync(hospitals);

            // Verify all hospitals have complete case
            for (const h of hospitals) {
                const allCase = h.smn.list('rarasnet/cases/gaucher-001');
                expect(allCase.length).toBeGreaterThanOrEqual(4);

                // Search specific finding
                const enzymeResults = h.smn.search({ query: 'glucocerebrosidase' });
                expect(enzymeResults.total).toBeGreaterThanOrEqual(1);
            }

            // Cross-attestation: pediatrics and hematology confirm metabolic's enzyme assay
            const metabolicFindings = pediatrics.smn.search({
                namespace: 'rarasnet/cases/gaucher-001/metabolic',
                query: 'enzyme',
            });
            const enzymeAssay = metabolicFindings.memories[0];
            pediatrics.smn.attest(enzymeAssay.id, 'confirm', { name: 'H. Pediátrico' });

            const hematoFindings = hemato.smn.search({
                namespace: 'rarasnet/cases/gaucher-001/metabolic',
                query: 'enzyme',
            });
            hemato.smn.attest(hematoFindings.memories[0].id, 'confirm', { name: 'Centro Hematologia' });

            // Sync attestations
            fullMeshSync(hospitals);

            // Metabolic should see verified enzyme assay
            const verifiedAssay = metabolic.smn.get(enzymeAssay.id);
            expect(verifiedAssay).toBeDefined();
            expect(verifiedAssay!.attestations.length).toBeGreaterThanOrEqual(2);
            expect(verifiedAssay!.confidence).toBeGreaterThan(0.96);
        });
    });

    // ─── Federation-Wide Knowledge ─────────────────────────────

    describe('Federation-Wide Knowledge Network', () => {
        it('should enable cross-case learning through shared memory', () => {
            const genetics = createHospital('H. Genética', 'genetics', 'São Paulo');
            const research = createHospital('Inst. Pesquisa', 'research', 'Stockholm');
            hospitals = [genetics, research];

            // Genetics shares protocol knowledge
            genetics.smn.put('rarasnet/protocols', 'genetic-testing-eds', [
                '# Genetic Testing Protocol for Suspected EDS',
                '1. Initial: targeted COL3A1 sequencing (turnaround: 2-3 weeks)',
                '2. If negative: whole exome sequencing (turnaround: 6-8 weeks)',
                '3. Variants classified per ACMG guidelines',
                '4. VUS require segregation analysis in family members',
            ].join('\n'), {
                contentType: 'markdown',
                tags: ['protocol', 'genetic-testing', 'EDS'],
                domain: ['genetics', 'clinical-protocols'],
                confidence: 0.9,
                description: 'Standard genetic testing protocol for suspected Ehlers-Danlos syndrome',
            });

            genetics.smn.put('rarasnet/protocols', 'genetic-testing-gaucher', [
                '# Genetic Testing Protocol for Suspected Gaucher Disease',
                '1. Initial: DBS beta-glucocerebrosidase enzyme activity',
                '2. If deficient (<15% normal): GBA gene sequencing',
                '3. Genotype-phenotype correlation for type prediction',
                '4. Carrier testing for family members',
            ].join('\n'), {
                contentType: 'markdown',
                tags: ['protocol', 'genetic-testing', 'Gaucher'],
                domain: ['genetics', 'metabolic-medicine'],
                confidence: 0.9,
                description: 'Standard genetic testing protocol for suspected Gaucher disease',
            });

            // Genetics shares population data
            genetics.smn.put('rarasnet/epidemiology', 'eds-prevalence', JSON.stringify({
                disease: 'Vascular EDS',
                prevalence: '1:50,000 - 1:200,000',
                regions: {
                    global: '1:100,000',
                    ashkenazi: '1:50,000',
                    brazil: 'Unknown (estimated ~2,000 cases)',
                },
                sources: ['Orphanet', 'GeneReviews', 'OMIM #130050'],
            }), {
                contentType: 'json',
                tags: ['epidemiology', 'prevalence', 'EDS', 'vascular'],
                domain: ['epidemiology', 'genetics'],
                confidence: 0.85,
                description: 'Vascular EDS prevalence data by region',
            });

            gossipSync(genetics, [research]);

            // Research can search across all shared knowledge
            const allProtocols = research.smn.search({
                namespace: 'rarasnet/protocols',
                tags: ['genetic-testing'],
            });
            expect(allProtocols.total).toBe(2);

            // Research can find EDS-specific knowledge
            const edsKnowledge = research.smn.search({ query: 'EDS' });
            expect(edsKnowledge.total).toBeGreaterThanOrEqual(2);

            // Research enriches with literature reference
            research.smn.put('rarasnet/literature', 'eds-management-2024', JSON.stringify({
                title: 'Management of Vascular Ehlers-Danlos Syndrome: Updated Guidelines',
                journal: 'European Journal of Human Genetics',
                year: 2024,
                doi: '10.1038/s41431-024-xxxxx',
                keyFindings: [
                    'Celiprolol reduces arterial events by 64%',
                    'Avoid arteriography when possible',
                    'Screening intervals: annual aortic imaging',
                ],
            }), {
                contentType: 'json',
                tags: ['literature', 'EDS', 'management', 'guidelines'],
                domain: ['medicine', 'genetics', 'cardiology'],
                confidence: 0.95,
                description: 'Updated vEDS management guidelines (2024) - celiprolol evidence',
            });

            gossipSync(research, [genetics]);

            // Genetics now has literature from research
            const literature = genetics.smn.search({
                namespace: 'rarasnet/literature',
                query: 'celiprolol',
            });
            expect(literature.total).toBe(1);
            expect(literature.memories[0].confidence).toBe(0.95);
        });

        it('should support subscription-driven notifications for new cases', () => {
            const genetics = createHospital('H. Genética', 'genetics', 'São Paulo');
            const specialist = createHospital('EDS Specialist', 'eds-expert', 'NYC');
            hospitals = [genetics, specialist];

            // Specialist subscribes to all EDS cases
            const notifications: Array<{ memory: SharedMemory; action: string }> = [];
            const sub = specialist.smn.subscribe('rarasnet/cases/*', {
                minConfidence: 0.5,
            });
            specialist.smn.on(sub.eventName, (e: any) => notifications.push(e));

            // Genetics publishes new case → specialist gets notified when synced
            genetics.smn.put('rarasnet/cases/eds-002', 'presentation', 'New suspected vEDS case: 42M', {
                tags: ['EDS', 'vascular'],
                confidence: 0.6,
            });

            gossipSync(genetics, [specialist]);

            // Specialist should have been notified via subscription
            // (notification fires on mergeRemote which triggers notifySubscribers)
            expect(notifications).toHaveLength(1);
            expect(notifications[0].action).toBe('synced');
            expect(notifications[0].memory.key).toBe('presentation');
        });

        it('should generate complete federation statistics', () => {
            const h1 = createHospital('Hospital A', 'genetics', 'SP');
            const h2 = createHospital('Hospital B', 'cardiology', 'RJ');
            const h3 = createHospital('Hospital C', 'pathology', 'CWB');
            hospitals = [h1, h2, h3];

            // Each hospital contributes knowledge
            h1.smn.put('rarasnet/cases/case1', 'genetics', 'Genetic data');
            h1.smn.put('rarasnet/protocols', 'protocol1', 'Protocol 1');
            h2.smn.put('rarasnet/cases/case1', 'cardiology', 'Cardiac data');
            h3.smn.put('rarasnet/cases/case1', 'pathology', 'Pathology data');
            h3.smn.put('rarasnet/cases/case2', 'pathology', 'Another case');

            // Full sync
            fullMeshSync(hospitals);

            // Each hospital should see full picture
            for (const h of hospitals) {
                const stats = h.smn.getStats();
                expect(stats.totalMemories).toBe(5);
                expect(stats.uniqueContributors).toBe(3);
                expect(stats.namespaceCount).toBeGreaterThanOrEqual(3);

                // Namespace listing
                const namespaces = h.smn.listNamespaces('rarasnet');
                expect(namespaces.length).toBeGreaterThanOrEqual(3);
            }
        });
    });

    // ─── Stress: 10-Hospital Federation ─────────────────────────

    describe('Stress: 10-Hospital Network', () => {
        it('should converge with 10 hospitals and 50 memories', () => {
            const specialties = [
                'genetics', 'neurology', 'immunology', 'metabolic', 'oncology',
                'cardiology', 'pediatrics', 'hematology', 'endocrinology', 'pathology',
            ];

            // Create 10 hospitals
            for (let i = 0; i < 10; i++) {
                hospitals.push(createHospital(
                    `Hospital ${i + 1}`,
                    specialties[i],
                    `City ${i + 1}`,
                ));
            }

            // Each hospital publishes 5 memories
            for (const h of hospitals) {
                for (let j = 0; j < 5; j++) {
                    h.smn.put(
                        `rarasnet/data/${h.specialty}`,
                        `finding-${j}`,
                        `${h.name} finding ${j}: Data from ${h.specialty} department`,
                        {
                            tags: [h.specialty, 'finding'],
                            domain: ['medicine', h.specialty],
                            confidence: 0.7 + Math.random() * 0.3,
                        },
                    );
                }
            }

            // Full mesh sync (simulates gossip convergence)
            fullMeshSync(hospitals);

            // All hospitals should have all 50 memories
            for (const h of hospitals) {
                const all = h.smn.list('rarasnet');
                expect(all).toHaveLength(50);

                const stats = h.smn.getStats();
                expect(stats.totalMemories).toBe(50);
                expect(stats.uniqueContributors).toBe(10);
            }

            // Search should work across all hospital data
            const geneticsResults = hospitals[0].smn.search({
                domain: ['genetics'],
            });
            expect(geneticsResults.total).toBe(5);

            const allFindings = hospitals[5].smn.search({
                tags: ['finding'],
            });
            expect(allFindings.total).toBe(50);
        });
    });
});
