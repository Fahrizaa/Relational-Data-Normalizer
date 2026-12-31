const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const State = require('../js/state.js');
const DataIO = require('../js/data-io.js');
const Engine = require('../js/normalization-engine.js');
const Exporters = require('../js/exporters.js');
const Gemini = require('../js/gemini-client.js');

describe('Normalization Engine Core', () => {
  it('computes attribute closure and candidate keys accurately', () => {
    const cols = ['A', 'B', 'C', 'D'];
    const fds = [
      { lhs: ['A', 'B'], rhs: ['C'] },
      { lhs: ['C'], rhs: ['D'] },
      { lhs: ['D'], rhs: ['A'] }
    ];
    const clAB = Engine.computeClosure(['A', 'B'], fds);
    assert.deepEqual([...clAB].sort(), ['A', 'B', 'C', 'D']);

    const cks = Engine.findCandidateKeys(cols, fds);
    const ckSigs = cks.map(k => [...k].sort().join(',')).sort();
    assert.deepEqual(ckSigs, ['A,B', 'B,C', 'B,D']);
  });

  it('validates Primary Key against FD superkey and actual data uniqueness', () => {
    const nota = State.MOCK_NOTA_DATA;
    const validRes = Engine.validatePrimaryKey(['NoNota', 'KodeBarang'], nota.columns, nota.fds, nota.data);
    assert.equal(validRes.isValid, true);
    assert.equal(validRes.status, 'valid');

    const dupRes = Engine.validatePrimaryKey(['NoNota'], nota.columns, nota.fds, nota.data);
    assert.equal(dupRes.isValid, false);
    assert.equal(dupRes.isUniqueInData, false);
    assert.equal(dupRes.isSuperkey, false);

    const nonMinimalRes = Engine.validatePrimaryKey(['NoNota', 'KodeBarang', 'Jumlah'], nota.columns, nota.fds, nota.data);
    assert.equal(nonMinimalRes.status, 'warning');
    assert.equal(nonMinimalRes.isMinimal, false);
  });

  it('normalizes MOCK_NOTA_DATA cleanly across 2NF, 3NF, BCNF with PK+FK and Chase lossless verification', () => {
    const nota = State.MOCK_NOTA_DATA;
    const res = Engine.runFullNormalization(
      nota.columns,
      nota.primaryKeys,
      nota.fds,
      nota.data,
      nota.suggestedTables3NF
    );

    // 2NF should produce 3 tables (Nota with transitive NamaPelanggan, Barang, Detail_Nota)
    assert.equal(res.tables2NF.length, 3);
    const nota2NF = res.tables2NF.find(t => t.pk.includes('NoNota') && t.pk.length === 1);
    assert.ok(nota2NF, '2NF must contain Nota table');
    assert.ok(nota2NF.cols.includes('NamaPelanggan'), '2NF keeps transitive NamaPelanggan until 3NF');

    // 3NF should split Pelanggan out -> 4 tables total
    assert.equal(res.tables3NF.length, 4);
    const detail3NF = res.tables3NF.find(t => t.pk.includes('NoNota') && t.pk.includes('KodeBarang'));
    assert.ok(detail3NF, '3NF must keep Detail table with composite PK');
    assert.deepEqual([...detail3NF.pfk].sort(), ['KodeBarang', 'NoNota']);
    assert.equal(detail3NF.references.length, 2);

    assert.equal(res.verification3NF.isAttributePreserving, true);
    assert.equal(res.verification3NF.isLosslessJoin, true);
    assert.equal(res.verification3NF.isDependencyPreserving, true);
    assert.equal(res.bcnf.isAlreadyBCNF, true);
  });

  it('normalizes MOCK_GAJI_DATA and MOCK_KRS_DATA across 2NF and 3NF', () => {
    const gaji = State.MOCK_GAJI_DATA;
    const gajiRes = Engine.runFullNormalization(
      gaji.columns,
      gaji.primaryKeys,
      gaji.fds,
      gaji.data,
      gaji.suggestedTables3NF
    );
    assert.equal(gajiRes.tables2NF.length, 2);
    assert.equal(gajiRes.tables3NF.length, 3);
    assert.equal(gajiRes.verification3NF.isLosslessJoin, true);
    assert.equal(gajiRes.verification3NF.isDependencyPreserving, true);

    const krs = State.MOCK_KRS_DATA;
    const krsRes = Engine.runFullNormalization(
      krs.columns,
      krs.primaryKeys,
      krs.fds,
      krs.data,
      krs.suggestedTables3NF
    );
    assert.equal(krsRes.tables2NF.length, 3);
    assert.equal(krsRes.tables3NF.length, 4);
    assert.equal(krsRes.verification3NF.isLosslessJoin, true);
    assert.equal(krsRes.verification3NF.isDependencyPreserving, true);
  });

  it('detects and decomposes BCNF violation while preserving 3NF', () => {
    const bcnfCase = State.MOCK_BCNF_DATA;
    const res = Engine.runFullNormalization(
      bcnfCase.columns,
      bcnfCase.primaryKeys,
      bcnfCase.fds,
      bcnfCase.data,
      bcnfCase.suggestedTables3NF
    );

    // 3NF keeps 1 table because MataKuliah is prime
    assert.equal(res.tables3NF.length, 1);
    assert.equal(res.bcnf.isAlreadyBCNF, false);
    assert.equal(res.bcnf.violations.length, 1);
    assert.equal(res.bcnf.tables.length, 2);
    assert.ok(res.bcnf.tables.some(t => t.name === 'Tabel_Dosen'), 'BCNF split should name DosenPengampu table semantically');
    assert.equal(res.verificationBCNF.isLosslessJoin, true);
    // Classic textbook BCNF tradeoff: NIM, MataKuliah -> DosenPengampu is not preserved
    assert.equal(res.verificationBCNF.isDependencyPreserving, false);
  });

  it('regression: 3NF reflects user FD edits instead of stale AI suggestedTables3NF', () => {
    const nota = State.MOCK_NOTA_DATA;
    // User removes transitive FD KodePelanggan -> NamaPelanggan, but stale suggestedTables3NF still has 4 tables
    const editedFds = nota.fds.filter(fd => !(fd.lhs.length === 1 && fd.lhs[0] === 'KodePelanggan'));
    const res = Engine.runFullNormalization(
      nota.columns,
      nota.primaryKeys,
      editedFds,
      nota.data,
      nota.suggestedTables3NF
    );

    // Without KodePelanggan -> NamaPelanggan, 3NF MUST produce 3 tables (NOT 4 from stale AI suggestion)
    assert.equal(res.tables3NF.length, 3);
  });

  it('handles multi-hop transitive chains in 3NF (7 tables, 6 relationships, lossless & BCNF)', () => {
    const cols = [
      'NoNota', 'Tanggal', 'KodePelanggan', 'NamaPelanggan', 'KodeKota', 'NamaKota',
      'KodeKasir', 'NamaKasir', 'KodeBarang', 'NamaBarang', 'KodeKategori', 'NamaKategori',
      'HargaSatuan', 'Jumlah'
    ];
    const fds = [
      { lhs: ['NoNota'], rhs: ['Tanggal', 'KodePelanggan', 'KodeKasir'] },
      { lhs: ['KodePelanggan'], rhs: ['NamaPelanggan', 'KodeKota'] },
      { lhs: ['KodeKota'], rhs: ['NamaKota'] },
      { lhs: ['KodeKasir'], rhs: ['NamaKasir'] },
      { lhs: ['KodeBarang'], rhs: ['NamaBarang', 'KodeKategori', 'HargaSatuan'] },
      { lhs: ['KodeKategori'], rhs: ['NamaKategori'] },
      { lhs: ['NoNota', 'KodeBarang'], rhs: ['Jumlah'] }
    ];
    const res = Engine.runFullNormalization(cols, ['NoNota', 'KodeBarang'], fds, [], []);
    assert.equal(res.tables3NF.length, 7, 'Should decompose multi-hop chain cleanly into 7 tables');
    assert.equal(res.verification3NF.isLosslessJoin, true);
    assert.equal(res.verification3NF.isDependencyPreserving, true);
    assert.equal(res.bcnf.isAlreadyBCNF, true);
    const rels = Exporters.extractErdRelationships(res.tables3NF);
    assert.equal(rels.edges.length, 6, '7-table 3NF schema should produce 6 1:N relationships');
  });

  it('detects concrete redundancy, update, insert, and delete anomalies from data', () => {
    const nota = State.MOCK_NOTA_DATA;
    const anomalies = Engine.detectAnomalies(nota.columns, nota.data, nota.primaryKeys, nota.fds);
    assert.equal(anomalies.hasAnomalies, true);
    const types = anomalies.items.map(i => i.type);
    assert.ok(types.includes('redundancy'));
    assert.ok(types.includes('update'));
    assert.ok(types.includes('insert'));
    assert.ok(types.includes('delete'));
  });
});

describe('Data I/O: CSV Parser, 1NF Atomizer, UNF Grouping & Local FD Discovery', () => {
  it('parses RFC-4180 CSV with quotes and TSV paste from Excel', () => {
    const csv = 'NoOrder,Nama,Catatan\n"O-01","Budi, S.T.","Item ""A"", baru"\n"O-02","Siti","Normal"';
    const parsedCsv = DataIO.parseDelimitedText(csv);
    assert.deepEqual(parsedCsv.columns, ['NoOrder', 'Nama', 'Catatan']);
    assert.equal(parsedCsv.data.length, 2);
    assert.equal(parsedCsv.data[0][2], 'Item "A", baru');

    const tsv = 'Kode\tProduk\tHarga\nP1\tKopi\t15000\nP2\tTeh\t10000';
    const parsedTsv = DataIO.parseDelimitedText(tsv);
    assert.equal(parsedTsv.delimiter, '\t');
    assert.equal(parsedTsv.data[0][2], 15000);
  });

  it('detects multi-value cells without false positives on currency or academic degrees and zips paired lists', () => {
    const cols = ['NoNota', 'NamaDosen', 'Harga', 'KodeBarang', 'Qty'];
    const rows = [
      ['N-1', 'Bambang Kusuma, M.T.', '18,000', 'B-10; B-12', '2; 1'],
      ['N-2', 'Dr. Hendra', '15,000', 'B-10', '3']
    ];

    const findings = DataIO.detectNonAtomicCells(cols, rows);
    assert.equal(findings.length, 2);
    assert.deepEqual(
      findings.map(f => f.column),
      ['KodeBarang', 'Qty']
    );

    const atomized = DataIO.atomizeTable(cols, rows);
    assert.equal(atomized.expandedRowCount, 3);
    assert.equal(atomized.rows[0][3], 'B-10');
    assert.equal(atomized.rows[0][4], 2);
    assert.equal(atomized.rows[1][3], 'B-12');
    assert.equal(atomized.rows[1][4], 1);
  });

  it('builds real UNF grouped view separating Header and Repeating Group', () => {
    const nota = State.MOCK_NOTA_DATA;
    const unf = DataIO.buildUnfGroupedView(nota.columns, nota.data, nota.primaryKeys, nota.fds);
    assert.equal(unf.hasRepeatingGroup, true);
    assert.equal(unf.groupKey, 'NoNota');
    assert.ok(unf.headerCols.includes('Tanggal'));
    assert.ok(unf.repeatingCols.includes('KodeBarang'));
    assert.equal(unf.groups.length, 3);
    assert.equal(unf.groups[0].items.length, 2);

    const krs = State.MOCK_KRS_DATA;
    const unfKrs = DataIO.buildUnfGroupedView(krs.columns, krs.data, krs.primaryKeys, krs.fds);
    assert.equal(unfKrs.groupKey, 'NIM');
    assert.ok(unfKrs.headerCols.includes('NamaMhs'));
    assert.ok(unfKrs.repeatingCols.includes('KodeMK'));
  });

  it('discovers functional dependencies locally from data without API key', () => {
    const nota = State.MOCK_NOTA_DATA;
    const disc = DataIO.discoverFunctionalDependencies(nota.columns, nota.data);
    assert.ok(disc.fds.length >= 2);
    const barangFd = disc.fds.find(fd => fd.lhs.length === 1 && fd.lhs[0] === 'KodeBarang');
    assert.ok(barangFd, 'Should discover KodeBarang determinant');
    assert.ok(barangFd.rhs.includes('NamaBarang'));
    assert.ok(barangFd.rhs.includes('HargaSatuan'));
  });
});

describe('Exporters: Smart Type Inference, Multi-Dialect SQL, Mermaid ERD & DBML', () => {
  it('infers accurate SQL data types from actual values', () => {
    assert.equal(Exporters.inferColumnType('Periode', ['2026-09', '2026-10'], 'mysql').canonical, 'VARCHAR');
    assert.equal(Exporters.inferColumnType('Tanggal', ['2026-03-28', '2026-03-29'], 'mysql').canonical, 'DATE');
    assert.equal(Exporters.inferColumnType('NilaiAngka', [88.5, 81.0, 91.25], 'mysql').sqlType, 'DECIMAL(15,2)');
    assert.equal(Exporters.inferColumnType('NilaiAngka', [88.5, 81.0, 91.25], 'postgresql').sqlType, 'NUMERIC(15,2)');
    assert.equal(Exporters.inferColumnType('NilaiAngka', [88.5, 81.0, 91.25], 'sqlite').sqlType, 'REAL');
    assert.equal(Exporters.inferColumnType('NIM', ['001234', '001235'], 'mysql').canonical, 'VARCHAR');
  });

  it('generates multi-dialect SQL DDL and escaped INSERT INTO statements in topological order', () => {
    const nota = State.MOCK_NOTA_DATA;
    const rowsWithQuote = nota.data.map(r => [...r]);
    rowsWithQuote[0][3] = "Budi O'Brien";

    const res = Engine.runFullNormalization(
      nota.columns,
      nota.primaryKeys,
      nota.fds,
      rowsWithQuote,
      nota.suggestedTables3NF
    );

    const mysqlSql = Exporters.generateSQL(res.tables3NF, nota.columns, rowsWithQuote, {
      dialect: 'mysql',
      includeInserts: true
    });
    assert.ok(mysqlSql.includes('CREATE TABLE tabel_pelanggan'));
    assert.ok(mysqlSql.includes("INSERT INTO tabel_pelanggan"));
    assert.ok(mysqlSql.includes("'Budi O''Brien'"));
    // Parent table tabel_pelanggan must appear before child table tabel_nota_penjualan
    assert.ok(mysqlSql.indexOf('CREATE TABLE tabel_pelanggan') < mysqlSql.indexOf('CREATE TABLE tabel_nota_penjualan'));

    const sqliteSql = Exporters.generateSQL(res.tables3NF, nota.columns, rowsWithQuote, {
      dialect: 'sqlite',
      includeInserts: false
    });
    assert.ok(sqliteSql.includes('PRAGMA foreign_keys = ON;'));
    assert.ok(!sqliteSql.includes('INSERT INTO'));
  });

  it('generates valid Mermaid erDiagram, DBML, Markdown report, and project round-trip JSON', () => {
    const krs = State.MOCK_KRS_DATA;
    const res = Engine.runFullNormalization(krs.columns, krs.primaryKeys, krs.fds, krs.data, krs.suggestedTables3NF);

    const mermaid = Exporters.generateMermaidERD(res.tables3NF, krs.columns, krs.data);
    assert.ok(mermaid.startsWith('erDiagram'));
    assert.ok(mermaid.includes('PK,FK'));
    assert.ok(mermaid.includes('||--o{'));
    assert.ok(mermaid.includes('"1:N (NIM)"'), 'ERD edge label must explicitly include 1:N cardinality text');
    assert.ok(mermaid.includes('"1:N (KodeMK)"'), 'ERD edge label must explicitly include 1:N cardinality text');

    const rels = Exporters.extractErdRelationships(res.tables3NF);
    assert.equal(rels.edges.length, 3);
    assert.ok(rels.edges.every(e => e.cardinality === '1:N'));
    assert.equal(rels.manyToManyBridges.length, 1);
    assert.equal(rels.manyToManyBridges[0].bridgeTable, 'Tabel_Nilai_KRS');

    const dbml = Exporters.generateDBML(res.tables3NF, krs.columns, krs.data);
    assert.ok(dbml.includes('Table tabel_mahasiswa'));
    assert.ok(dbml.includes('Ref:'));

    const fakeState = { ...State.createInitialState(), ...krs, rawData: krs.data };
    const md = Exporters.generateMarkdownReport(fakeState, res, res.tables3NF, '3NF');
    assert.ok(md.includes('# Laporan Normalisasi Basis Data Relasional'));
    assert.ok(md.includes('```mermaid'));
    assert.ok(md.includes('```sql'));

    const serialized = State.serializeProject(fakeState);
    const restored = State.deserializeProject(serialized);
    assert.deepEqual(restored.columns, krs.columns);
    assert.equal(restored.rawData.length, krs.data.length);

    const lrMermaid = Exporters.generateMermaidERD(res.tables3NF, krs.columns, krs.data, { direction: 'LR' });
    assert.ok(lrMermaid.includes('direction LR'));
  });

  it('resolves complex ERD overlapping relationship labels and avoids entity obstacles', () => {
    // 8 overlapping relationship labels clustered near the same midpoint + 1 central entity obstacle
    const overlappingLabels = [
      { id: 'r1', x: 200, y: 150, width: 110, height: 22 },
      { id: 'r2', x: 205, y: 152, width: 115, height: 22 },
      { id: 'r3', x: 210, y: 150, width: 120, height: 22 },
      { id: 'r4', x: 200, y: 155, width: 105, height: 22 },
      { id: 'r5', x: 215, y: 158, width: 118, height: 22 },
      { id: 'r6', x: 202, y: 151, width: 112, height: 22 },
      { id: 'r7', x: 208, y: 154, width: 125, height: 22 },
      { id: 'r8', x: 204, y: 153, width: 108, height: 22 }
    ];
    const entityObstacles = [{ x: 180, y: 20, width: 180, height: 90 }];

    const resolved = Exporters.resolveLabelBoxOverlaps(overlappingLabels, entityObstacles, {
      padX: 12,
      padY: 10,
      obsPad: 8,
      maxIterations: 120
    });

    assert.equal(resolved.remainingLabelOverlaps, 0, 'Zero relationship labels may overlap after resolution');
    // Verify no resolved label intersects the entity obstacle
    for (const b of resolved.boxes) {
      const obs = entityObstacles[0];
      const ox = Math.min(b.x + b.width, obs.x + obs.width) - Math.max(b.x, obs.x);
      const oy = Math.min(b.y + b.height, obs.y + obs.height) - Math.max(b.y, obs.y);
      assert.ok(ox <= 0 || oy <= 0, `Label ${b.id} must not overlap entity box`);
    }
  });
});

describe('Gemini Client: Structured Error Classification', () => {
  it('classifies HTTP 401/403/413/429/503 and Timeout/Network errors with concrete reasons & suggestions', () => {
    const err401 = Gemini.classifyHttpError(401, 'API key not valid', 'gemini-2.5-flash');
    assert.equal(err401.code, 'INVALID_API_KEY');
    assert.equal(err401.openApiKey, true);

    const err429 = Gemini.classifyHttpError(429, 'RESOURCE_EXHAUSTED: quota exceeded', 'gemini-2.5-flash');
    assert.equal(err429.code, 'RATE_LIMIT');
    assert.equal(err429.fallbackable, true);

    const err503 = Gemini.classifyHttpError(503, 'Service unavailable', 'gemini-2.5-flash');
    assert.equal(err503.code, 'SERVER_BUSY');
    assert.equal(err503.fallbackable, true);

    const err413 = Gemini.classifyHttpError(413, 'Request entity too large', 'gemini-2.5-flash');
    assert.equal(err413.code, 'PAYLOAD_TOO_LARGE');

    const timeoutErr = new Error('Batas waktu 55 detik terlampaui');
    timeoutErr.name = 'TimeoutError';
    const classifiedTimeout = Gemini.classifyRuntimeError(timeoutErr, {
      mimeType: 'application/pdf',
      payloadBytes: 5 * 1024 * 1024,
      attempts: [{ model: 'gemini-2.5-flash', status: 'TIMEOUT', durationSec: '55.0', detail: 'timeout' }]
    });
    assert.equal(classifiedTimeout.code, 'TIMEOUT');
    assert.ok(classifiedTimeout.suggestion.includes('PDF'));

    const netErr = new TypeError('Failed to fetch');
    const classifiedNet = Gemini.classifyRuntimeError(netErr);
    assert.equal(classifiedNet.code, 'NETWORK_ERROR');
  });

  it('filters, version-sorts, and routes Flash vs Pro vs specific model preferences safely', () => {
    const mockRawModels = [
      { name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.5-pro', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-tts', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3-pro-image', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.5-transcribe', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] }
    ];

    const filtered = Gemini.sortAndFilterModels(mockRawModels);
    assert.equal(filtered.length, 4);
    assert.ok(!filtered.some(m => /(tts|embedding|-image|transcribe)/i.test(m.id)));
    // Highest version (3.5) must come before 2.5 and 2.0
    assert.equal(filtered[0].version, 3.5);

    const fastOrder = Gemini.orderCandidatesByPreference(filtered, 'auto-fast');
    assert.equal(fastOrder[0], 'gemini-3.5-flash-lite');

    const proOrder = Gemini.orderCandidatesByPreference(filtered, 'auto-pro');
    assert.equal(proOrder[0], 'gemini-3.5-pro');

    const explicitOrder = Gemini.orderCandidatesByPreference(filtered, 'gemini-2.5-pro');
    assert.equal(explicitOrder[0], 'gemini-2.5-pro');

    // Flash 3.5 gets thinkingBudget: 0, while Pro 3.5 does NOT force thinkingBudget: 0
    const flashCfg = Gemini.buildGenerationConfig('gemini-3.5-flash-lite');
    assert.deepEqual(flashCfg.thinkingConfig, { thinkingBudget: 0 });
    const proCfg = Gemini.buildGenerationConfig('gemini-3.5-pro');
    assert.equal(proCfg.thinkingConfig, undefined);
  });
});

describe('HTML & Controller DOM ID Integrity', () => {
  it('ensures every getElementById referenced in script.js exists in index.html', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const js = fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8');
    const ids = [...new Set([...js.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map(m => m[1]))];
    const missing = ids.filter(id => !html.includes(`id="${id}"`));
    assert.deepEqual(missing, [], `Missing DOM IDs in index.html: ${missing.join(', ')}`);
  });
});
