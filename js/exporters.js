(function (root, factory) {
  const exportsObj = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  }
  if (root) {
    root.RDN = root.RDN || {};
    root.RDN.Exporters = exportsObj;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function sanitizeIdentifier(name, fallback = 'kolom') {
    let clean = String(name || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '');
    if (!clean) clean = fallback;
    if (/^[0-9]/.test(clean)) clean = `t_${clean}`;
    return clean;
  }

  function sanitizeMermaidId(name, fallback = 'Entity') {
    let clean = String(name || '')
      .trim()
      .replace(/[^a-zA-Z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '');
    if (!clean) clean = fallback;
    if (/^[0-9]/.test(clean)) clean = `E_${clean}`;
    return clean;
  }

  function isValidIsoDate(str) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
    if (!match) return false;
    const y = Number(match[1]);
    const m = Number(match[2]);
    const d = Number(match[3]);
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }

  function isValidIsoTimestamp(str) {
    return /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(str);
  }

  /**
   * Inferensi tipe data kolom berdasarkan inspeksi nilai aktual + petunjuk nama kolom.
   */
  function inferColumnType(colName, values = [], dialect = 'mysql') {
    const nonEmpty = (values || [])
      .filter(v => v !== undefined && v !== null && String(v).trim() !== '')
      .map(v => String(v).trim());

    const isCodeLikeName = /(^id$|_id$|^id_|kode|kd_|no_|nomor|nota|nim|nip|nik|telp|hp|phone|zip|pos|periode|semester)/i.test(
      colName || ''
    );
    const isBoolLikeName = /^(is_|has_|flag_|aktif|status_aktif)/i.test(colName || '');

    let canonical = 'VARCHAR';
    let varcharLen = 255;

    if (nonEmpty.length > 0) {
      const allIsoDate = nonEmpty.every(isValidIsoDate);
      const allTimestamp = !allIsoDate && nonEmpty.every(isValidIsoTimestamp);
      const allBool = isBoolLikeName && nonEmpty.every(s => /^(true|false|0|1)$/i.test(s));
      const hasLeadingZero = nonEmpty.some(s => /^0\d+$/.test(s));
      const allNumeric = !hasLeadingZero && nonEmpty.every(s => /^-?\d+(\.\d+)?$/.test(s));

      if (allIsoDate) {
        canonical = 'DATE';
      } else if (allTimestamp) {
        canonical = 'TIMESTAMP';
      } else if (allBool) {
        canonical = 'BOOLEAN';
      } else if (allNumeric && !isCodeLikeName) {
        const hasDecimal = nonEmpty.some(s => s.includes('.'));
        if (hasDecimal) {
          canonical = 'DECIMAL';
        } else {
          const maxAbs = Math.max(...nonEmpty.map(s => Math.abs(Number(s))));
          canonical = maxAbs > 2147483647 ? 'BIGINT' : 'INT';
        }
      } else {
        const maxLen = Math.max(...nonEmpty.map(s => s.length));
        if (maxLen > 255) {
          canonical = 'TEXT';
        } else {
          canonical = 'VARCHAR';
          varcharLen = maxLen <= 20 ? 50 : maxLen <= 80 ? 150 : 255;
        }
      }
    } else {
      // Fallback jika belum ada nilai data
      if (/(tanggal|tgl|birth|lahir|date)/i.test(colName) && !/periode|semester/i.test(colName)) {
        canonical = 'DATE';
      } else if (/(ipk|nilai_angka|persen|rate|bobot|berat|tinggi|skor)/i.test(colName)) {
        canonical = 'DECIMAL';
      } else if (/(harga|jumlah|gaji|tunjangan|potongan|total|sks|kuantitas|qty|stok)/i.test(colName)) {
        canonical = 'INT';
      } else {
        canonical = 'VARCHAR';
        varcharLen = 255;
      }
    }

    const sqlType = mapTypeToDialect(canonical, varcharLen, dialect);
    return {
      canonical,
      sqlType,
      mermaidType: canonical === 'TIMESTAMP' ? 'DATETIME' : canonical,
      dbmlType: canonical === 'VARCHAR' ? `varchar(${varcharLen})` : sqlType.toLowerCase(),
      isNumeric: canonical === 'INT' || canonical === 'BIGINT' || canonical === 'DECIMAL'
    };
  }

  function mapTypeToDialect(canonical, varcharLen, dialect) {
    const d = (dialect || 'mysql').toLowerCase();
    if (d === 'sqlite') {
      switch (canonical) {
        case 'INT':
        case 'BIGINT':
        case 'BOOLEAN':
          return 'INTEGER';
        case 'DECIMAL':
          return 'REAL';
        case 'DATE':
        case 'TIMESTAMP':
        case 'VARCHAR':
        case 'TEXT':
        default:
          return 'TEXT';
      }
    }
    if (d === 'postgresql') {
      switch (canonical) {
        case 'INT':
          return 'INTEGER';
        case 'BIGINT':
          return 'BIGINT';
        case 'DECIMAL':
          return 'NUMERIC(15,2)';
        case 'DATE':
          return 'DATE';
        case 'TIMESTAMP':
          return 'TIMESTAMP';
        case 'BOOLEAN':
          return 'BOOLEAN';
        case 'TEXT':
          return 'TEXT';
        default:
          return `VARCHAR(${varcharLen})`;
      }
    }
    // Default: MySQL
    switch (canonical) {
      case 'INT':
        return 'INT';
      case 'BIGINT':
        return 'BIGINT';
      case 'DECIMAL':
        return 'DECIMAL(15,2)';
      case 'DATE':
        return 'DATE';
      case 'TIMESTAMP':
        return 'DATETIME';
      case 'BOOLEAN':
        return 'TINYINT(1)';
      case 'TEXT':
        return 'TEXT';
      default:
        return `VARCHAR(${varcharLen})`;
    }
  }

  function getColumnValues(colName, rawColumns, rawData) {
    const idx = (rawColumns || []).indexOf(colName);
    if (idx === -1 || !Array.isArray(rawData)) return [];
    return rawData.map(r => (Array.isArray(r) ? r[idx] : undefined));
  }

  /**
   * Memproyeksikan baris unik untuk suatu tabel hasil normalisasi.
   */
  function projectUniqueRows(tableCols, rawColumns, rawData) {
    const colIndices = (tableCols || []).map(c => (rawColumns || []).indexOf(c));
    const uniqueRows = [];
    const seen = new Set();

    (rawData || []).forEach(row => {
      if (!Array.isArray(row)) return;
      const subRow = colIndices.map(i => (i === -1 ? '' : row[i]));
      const hasData = subRow.some(val => val !== undefined && val !== null && String(val).trim() !== '');
      if (!hasData) return;
      const key = subRow.map(v => String(v ?? '')).join('\u0001');
      if (!seen.has(key)) {
        seen.add(key);
        uniqueRows.push(subRow);
      }
    });

    return uniqueRows;
  }

  /**
   * Pengurutan topologis tabel (parent/master dahulu sebelum child) agar DDL & INSERT bebas error FK.
   */
  function topologicalSortTables(tables) {
    const list = [...(tables || [])];
    const nameMap = new Map(list.map(t => [t.name, t]));
    const visited = new Set();
    const visiting = new Set();
    const ordered = [];

    function visit(t) {
      if (visited.has(t.name) || visiting.has(t.name)) return;
      visiting.add(t.name);
      const refs = Array.isArray(t.references) ? t.references : [];
      refs.forEach(ref => {
        const parent = nameMap.get(ref.refTable);
        if (parent && parent.name !== t.name) {
          visit(parent);
        }
      });
      visiting.delete(t.name);
      visited.add(t.name);
      ordered.push(t);
    }

    list.forEach(visit);
    return ordered;
  }

  function formatSqlLiteral(val, typeInfo, isRequired) {
    if (val === undefined || val === null || String(val).trim() === '') {
      return isRequired ? "''" : 'NULL';
    }
    const str = String(val).trim();
    if (typeInfo.isNumeric && /^-?\d+(\.\d+)?$/.test(str)) {
      return str;
    }
    if (typeInfo.canonical === 'BOOLEAN') {
      return /^(true|1)$/i.test(str) ? 'TRUE' : 'FALSE';
    }
    return `'${str.replace(/'/g, "''")}'`;
  }

  /**
   * Menghasilkan kueri SQL DDL multi-dialek (MySQL / PostgreSQL / SQLite) opsional lengkap dengan INSERT INTO.
   */
  function generateSQL(tables, rawColumns, rawData, options = {}) {
    const dialect = (options.dialect || 'mysql').toLowerCase();
    const includeInserts = options.includeInserts !== false;
    const stageLabel = options.stageLabel || '3NF';
    const sortedTables = topologicalSortTables(tables);

    const dialectLabels = {
      mysql: 'MySQL / MariaDB',
      postgresql: 'PostgreSQL',
      sqlite: 'SQLite 3'
    };

    let sql = `-- ==========================================================\n`;
    sql += `-- Kueri DDL Hasil Normalisasi Relasional (${stageLabel})\n`;
    sql += `-- Dialek SQL : ${dialectLabels[dialect] || dialect}\n`;
    sql += `-- Fitur      : PRIMARY KEY, FOREIGN KEY & Inferensi Tipe Data\n`;
    sql += `-- ==========================================================\n\n`;

    if (dialect === 'sqlite') {
      sql += `PRAGMA foreign_keys = ON;\n\n`;
    }

    const tableTypeMaps = new Map();

    sortedTables.forEach(t => {
      const cleanTableName = sanitizeIdentifier(t.name, 'tabel');
      const pkCols = Array.isArray(t.pk) && t.pk.length > 0 ? t.pk : Array.isArray(t.fk) ? t.fk : [];
      const fkCols = Array.isArray(t.fk) ? t.fk : [];
      const typeMap = {};

      sql += `CREATE TABLE ${cleanTableName} (\n`;

      const colDefs = t.cols.map(c => {
        const vals = getColumnValues(c, rawColumns, rawData);
        const typeInfo = inferColumnType(c, vals, dialect);
        typeMap[c] = typeInfo;
        const isRequired = pkCols.includes(c) || fkCols.includes(c);
        return `  ${sanitizeIdentifier(c)} ${typeInfo.sqlType}${isRequired ? ' NOT NULL' : ''}`;
      });
      tableTypeMaps.set(t.name, typeMap);

      if (pkCols.length > 0) {
        colDefs.push(`  PRIMARY KEY (${pkCols.map(p => sanitizeIdentifier(p)).join(', ')})`);
      }

      if (Array.isArray(t.references) && t.references.length > 0) {
        t.references.forEach((ref, idx) => {
          const refTableClean = sanitizeIdentifier(ref.refTable, 'tabel_master');
          const refColClean = sanitizeIdentifier(ref.refColumn || ref.column);
          const fkColClean = sanitizeIdentifier(ref.column);
          colDefs.push(
            `  CONSTRAINT fk_${cleanTableName}_${fkColClean}_${idx + 1} FOREIGN KEY (${fkColClean}) REFERENCES ${refTableClean} (${refColClean}) ON UPDATE CASCADE ON DELETE RESTRICT`
          );
        });
      }

      sql += colDefs.join(',\n') + `\n);\n\n`;
    });

    if (includeInserts && Array.isArray(rawData) && rawData.length > 0) {
      sql += `-- ==========================================================\n`;
      sql += `-- Data Sampel Terdeduplikasi (INSERT INTO: Master -> Anak)\n`;
      sql += `-- ==========================================================\n\n`;

      sortedTables.forEach(t => {
        const cleanTableName = sanitizeIdentifier(t.name, 'tabel');
        const rows = projectUniqueRows(t.cols, rawColumns, rawData);
        if (rows.length === 0) return;

        const pkCols = Array.isArray(t.pk) ? t.pk : [];
        const fkCols = Array.isArray(t.fk) ? t.fk : [];
        const typeMap = tableTypeMaps.get(t.name) || {};
        const colNamesSql = t.cols.map(c => sanitizeIdentifier(c)).join(', ');

        sql += `-- Data untuk ${cleanTableName}\n`;
        rows.forEach(row => {
          const valsSql = t.cols
            .map((c, idx) => {
              const isRequired = pkCols.includes(c) || fkCols.includes(c);
              return formatSqlLiteral(row[idx], typeMap[c] || { isNumeric: false, canonical: 'VARCHAR' }, isRequired);
            })
            .join(', ');
          sql += `INSERT INTO ${cleanTableName} (${colNamesSql}) VALUES (${valsSql});\n`;
        });
        sql += `\n`;
      });
    }

    return sql.trim() + '\n';
  }

  /**
   * Mengekstrak daftar relasi antar tabel beserta status kardinalitas eksplisit (1:1, 1:N)
   * serta deteksi tabel asosiatif yang menjembatani relasi M:N.
   */
  function extractErdRelationships(tables) {
    const sorted = topologicalSortTables(tables);
    const edges = [];
    const emittedRels = new Set();
    const manyToManyBridges = [];

    sorted.forEach(t => {
      const childId = sanitizeMermaidId(t.name, 'Entity');
      const pfkSet = new Set(Array.isArray(t.pfk) ? t.pfk : []);
      const bridgeParents = [];

      (t.references || []).forEach(ref => {
        const parentId = sanitizeMermaidId(ref.refTable, 'Parent');
        if (parentId === childId) return;

        const isOneToOne = Array.isArray(t.pk) && t.pk.length === 1 && t.pk[0] === ref.column;
        const cardinality = isOneToOne ? '1:1' : '1:N';
        const mermaidSymbol = isOneToOne ? '||--||' : '||--o{';
        const relKey = `${parentId}->${childId}:${ref.column}`;

        if (!emittedRels.has(relKey)) {
          emittedRels.add(relKey);
          const isPartOfBridge = pfkSet.has(ref.column) && pfkSet.size >= 2;
          if (isPartOfBridge && !bridgeParents.includes(ref.refTable)) {
            bridgeParents.push(ref.refTable);
          }

          edges.push({
            parentTable: ref.refTable,
            parentId,
            childTable: t.name,
            childId,
            column: ref.column,
            refColumn: ref.refColumn || ref.column,
            cardinality,
            mermaidSymbol,
            label: `${cardinality} (${sanitizeMermaidId(ref.column)})`,
            description: isOneToOne
              ? `Satu baris ${ref.refTable} berelasi tepat satu baris ${t.name}`
              : `Satu baris ${ref.refTable} dapat memiliki banyak baris ${t.name}`
          });
        }
      });

      if (bridgeParents.length >= 2) {
        manyToManyBridges.push({
          bridgeTable: t.name,
          parents: bridgeParents,
          cardinality: 'M:N',
          summary: `Relasi M:N antara ${bridgeParents.join(' & ')} dipecah menjadi dua relasi 1:N melalui tabel asosiatif ${t.name}.`
        });
      }
    });

    return { edges, manyToManyBridges };
  }

  /**
   * Menghasilkan sintaks Mermaid erDiagram yang valid dengan label status relasi eksplisit (1:N, 1:1).
   * Mendukung opsi arah layout ('TB' atau 'LR').
   */
  function generateMermaidERD(tables, rawColumns, rawData, options = {}) {
    const sorted = topologicalSortTables(tables);
    const direction = options.direction === 'LR' ? 'LR' : 'TB';
    const lines = ['erDiagram'];
    if (direction === 'LR') {
      lines.push('    direction LR');
    }

    sorted.forEach(t => {
      const entityId = sanitizeMermaidId(t.name, 'Entity');
      const pkSet = new Set(t.pk || []);
      const fkSet = new Set(t.fk || []);

      lines.push(`    ${entityId} {`);
      t.cols.forEach(c => {
        const vals = getColumnValues(c, rawColumns, rawData);
        const typeInfo = inferColumnType(c, vals, 'mysql');
        const attrId = sanitizeMermaidId(c, 'attr');
        const isPk = pkSet.has(c);
        const isFk = fkSet.has(c);
        let keyTag = '';
        if (isPk && isFk) keyTag = ' PK,FK';
        else if (isPk) keyTag = ' PK';
        else if (isFk) keyTag = ' FK';
        lines.push(`        ${typeInfo.mermaidType} ${attrId}${keyTag}`);
      });
      lines.push(`    }`);
    });

    const { edges } = extractErdRelationships(sorted);
    edges.forEach(edge => {
      lines.push(`    ${edge.parentId} ${edge.mermaidSymbol} ${edge.childId} : "${edge.label}"`);
    });

    return lines.join('\n');
  }

  /**
   * Menyelesaikan tabrakan 2D antar-kotak label relasi ERD (dan terhadap kotak entitas)
   * secara deterministik agar tidak ada label status relasi yang saling menumpuk
   * bahkan pada ERD kompleks.
   */
  function resolveLabelBoxOverlaps(labelBoxes, obstacleBoxes = [], options = {}) {
    const padX = options.padX !== undefined ? options.padX : 14;
    const padY = options.padY !== undefined ? options.padY : 10;
    const obsPad = options.obsPad !== undefined ? options.obsPad : 8;
    const maxIterations = options.maxIterations || 80;

    const items = (labelBoxes || []).map((b, idx) => ({
      id: b.id !== undefined ? b.id : idx,
      origX: b.x,
      origY: b.y,
      x: b.x,
      y: b.y,
      width: Math.max(1, b.width),
      height: Math.max(1, b.height)
    }));

    const obstacles = (obstacleBoxes || []).map(o => ({
      x: o.x,
      y: o.y,
      width: Math.max(1, o.width),
      height: Math.max(1, o.height)
    }));

    function rectOverlap(a, b, px, py) {
      const aL = a.x - px / 2;
      const aR = a.x + a.width + px / 2;
      const aT = a.y - py / 2;
      const aB = a.y + a.height + py / 2;

      const bL = b.x - px / 2;
      const bR = b.x + b.width + px / 2;
      const bT = b.y - py / 2;
      const bB = b.y + b.height + py / 2;

      const ox = Math.min(aR, bR) - Math.max(aL, bL);
      const oy = Math.min(aB, bB) - Math.max(aT, bT);
      return ox > 0 && oy > 0 ? { ox, oy } : null;
    }

    for (let iter = 0; iter < maxIterations; iter++) {
      let moved = false;

      // 1. Pisahkan setiap pasangan label relasi yang bertabrakan
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i];
          const b = items[j];
          const ov = rectOverlap(a, b, padX, padY);
          if (!ov) continue;

          moved = true;
          const aCx = a.x + a.width / 2;
          const aCy = a.y + a.height / 2;
          const bCx = b.x + b.width / 2;
          const bCy = b.y + b.height / 2;

          // Prioritaskan pergeseran vertikal jika overlap vertikal lebih kecil atau sejajar horizontal
          if (ov.oy <= ov.ox * 1.3) {
            const shiftY = ov.oy / 2 + 1;
            const dir = aCy <= bCy ? -1 : 1;
            a.y += dir * shiftY;
            b.y -= dir * shiftY;
          } else {
            const shiftX = ov.ox / 2 + 1;
            const dir = aCx <= bCx ? -1 : 1;
            a.x += dir * shiftX;
            b.x -= dir * shiftX;
          }
        }
      }

      // 2. Dorong label menjauh jika menabrak kotak entitas (obstacle)
      for (let i = 0; i < items.length; i++) {
        const a = items[i];
        for (let k = 0; k < obstacles.length; k++) {
          const obs = obstacles[k];
          const aL = a.x - obsPad / 2;
          const aR = a.x + a.width + obsPad / 2;
          const aT = a.y - obsPad / 2;
          const aB = a.y + a.height + obsPad / 2;

          const oL = obs.x - obsPad / 2;
          const oR = obs.x + obs.width + obsPad / 2;
          const oT = obs.y - obsPad / 2;
          const oB = obs.y + obs.height + obsPad / 2;

          const ox = Math.min(aR, oR) - Math.max(aL, oL);
          const oy = Math.min(aB, oB) - Math.max(aT, oT);
          if (ox <= 0 || oy <= 0) continue;

          moved = true;
          const pushUp = aB - oT;
          const pushDown = oB - aT;
          const pushLeft = aR - oL;
          const pushRight = oR - aL;
          const minPush = Math.min(pushUp, pushDown, pushLeft, pushRight);

          if (minPush === pushUp) a.y -= pushUp + 1;
          else if (minPush === pushDown) a.y += pushDown + 1;
          else if (minPush === pushLeft) a.x -= pushLeft + 1;
          else a.x += pushRight + 1;
        }
      }

      if (!moved) break;
    }

    // Hitung apakah masih ada sisa tabrakan antar-label
    let remainingLabelOverlaps = 0;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        if (rectOverlap(items[i], items[j], 0, 0)) remainingLabelOverlaps++;
      }
    }

    return {
      boxes: items.map(it => ({
        id: it.id,
        x: it.x,
        y: it.y,
        width: it.width,
        height: it.height,
        dx: it.x - it.origX,
        dy: it.y - it.origY
      })),
      remainingLabelOverlaps
    };
  }

  /**
   * Menghasilkan skema DBML untuk dbdiagram.io.
   */
  function generateDBML(tables, rawColumns, rawData) {
    const sorted = topologicalSortTables(tables);
    const lines = [
      '// DBML Schema dihasilkan oleh Relational Data Normalizer AI',
      '// Tempelkan kode ini ke https://dbdiagram.io/d untuk visualisasi interaktif',
      ''
    ];

    sorted.forEach(t => {
      const tableName = sanitizeIdentifier(t.name, 'tabel');
      const pkSet = new Set(t.pk || []);
      const fkSet = new Set(t.fk || []);

      lines.push(`Table ${tableName} {`);
      t.cols.forEach(c => {
        const vals = getColumnValues(c, rawColumns, rawData);
        const typeInfo = inferColumnType(c, vals, 'mysql');
        const attrs = [];
        if (pkSet.has(c)) attrs.push('pk');
        if (pkSet.has(c) || fkSet.has(c)) attrs.push('not null');
        const attrStr = attrs.length ? ` [${attrs.join(', ')}]` : '';
        lines.push(`  ${sanitizeIdentifier(c)} ${typeInfo.dbmlType}${attrStr}`);
      });
      if (t.description) {
        lines.push(`  Note: '${String(t.description).replace(/'/g, "\\'")}'`);
      }
      lines.push('}');
      lines.push('');
    });

    sorted.forEach(t => {
      const childName = sanitizeIdentifier(t.name, 'tabel');
      (t.references || []).forEach(ref => {
        const parentName = sanitizeIdentifier(ref.refTable, 'tabel_master');
        const fkCol = sanitizeIdentifier(ref.column);
        const refCol = sanitizeIdentifier(ref.refColumn || ref.column);
        lines.push(`Ref: ${childName}.${fkCol} > ${parentName}.${refCol}`);
      });
    });

    return lines.join('\n').trim() + '\n';
  }

  function renderMarkdownTable(cols, rows, pkSet = new Set(), fkSet = new Set()) {
    const headers = cols.map(c => {
      const tags = [];
      if (pkSet.has(c)) tags.push('PK');
      if (fkSet.has(c)) tags.push('FK');
      return tags.length ? `**${c}** (${tags.join('+')})` : c;
    });
    const sep = cols.map(() => '---');
    const body = rows.map(r => r.map(v => String(v ?? '-').replace(/\|/g, '\\|')).join(' | '));
    return [`| ${headers.join(' | ')} |`, `| ${sep.join(' | ')} |`, ...body.map(line => `| ${line} |`)].join('\n');
  }

  /**
   * Menghasilkan laporan dokumentasi lengkap dalam format Markdown.
   */
  function generateMarkdownReport(state, normResult, activeTables, stageLabel = '3NF') {
    const lines = [];
    lines.push('# Laporan Normalisasi Basis Data Relasional');
    lines.push(`> Dihasilkan oleh **Relational Data Normalizer AI** pada ${new Date().toLocaleString('id-ID')}`);
    lines.push('');

    lines.push('## 1. Atribut Universal & Functional Dependencies (FD)');
    lines.push(`- **Daftar Atribut (${state.columns.length}):** \`${state.columns.join('`, `')}\``);
    lines.push(`- **Primary Key Terpilih (1NF):** \`${(state.primaryKeys || []).join(', ')}\``);
    if (normResult?.candidateKeys?.length) {
      lines.push(
        `- **Candidate Key Terdeteksi:** ${normResult.candidateKeys.map(ck => `\`{${ck.join(', ')}}\``).join(', ')}`
      );
    }
    lines.push('');
    lines.push('### Daftar Functional Dependencies Aktif');
    (state.fds || []).forEach((fd, i) => {
      lines.push(`${i + 1}. \`${fd.lhs.join(', ')}\` → \`${fd.rhs.join(', ')}\``);
    });
    lines.push('');

    lines.push('## 2. First Normal Form (1NF)');
    lines.push(renderMarkdownTable(state.columns, state.rawData, new Set(state.primaryKeys || [])));
    lines.push('');

    if (normResult?.anomalies?.items?.length) {
      lines.push('## 3. Analisis Anomali Sebelum Normalisasi');
      normResult.anomalies.items.forEach(item => {
        lines.push(`- **${item.title}:** ${item.summary} _(${item.detail})_`);
      });
      lines.push('');
    }

    lines.push('## 4. Second Normal Form (2NF)');
    (normResult?.steps2NF || []).forEach(s => lines.push(`- ${s.summary}`));
    lines.push('');
    (normResult?.tables2NF || []).forEach(t => {
      lines.push(`### ${t.name}`);
      if (t.description) lines.push(`_${t.description}_`);
      const rows = projectUniqueRows(t.cols, state.columns, state.rawData);
      lines.push(renderMarkdownTable(t.cols, rows, new Set(t.pk), new Set(t.fk)));
      lines.push('');
    });

    lines.push('## 5. Third Normal Form (3NF)');
    (normResult?.steps3NF || []).forEach(s => lines.push(`- ${s.summary}`));
    if (normResult?.verification3NF) {
      const v = normResult.verification3NF;
      lines.push(`- **Lossless Join:** ${v.isLosslessJoin ? 'Terpenuhi (Valid)' : 'Perlu Pemeriksaan'}`);
      lines.push(`- **Dependency Preservation:** ${v.isDependencyPreserving ? 'Terpenuhi (Valid)' : 'Sebagian Tidak Terjaga'}`);
    }
    lines.push('');
    (normResult?.tables3NF || []).forEach(t => {
      lines.push(`### ${t.name}`);
      if (t.description) lines.push(`_${t.description}_`);
      const rows = projectUniqueRows(t.cols, state.columns, state.rawData);
      lines.push(renderMarkdownTable(t.cols, rows, new Set(t.pk), new Set(t.fk)));
      lines.push('');
    });

    if (normResult?.bcnf) {
      lines.push('## 6. Evaluasi Boyce-Codd Normal Form (BCNF)');
      if (normResult.bcnf.isAlreadyBCNF) {
        lines.push('Skema hasil 3NF **sudah memenuhi BCNF** (seluruh determinan non-trivial merupakan superkey).');
      } else {
        normResult.bcnf.violations.forEach(v => lines.push(`- ${v.summary}`));
        lines.push('');
        normResult.bcnf.tables.forEach(t => {
          lines.push(`### ${t.name} (BCNF)`);
          const rows = projectUniqueRows(t.cols, state.columns, state.rawData);
          lines.push(renderMarkdownTable(t.cols, rows, new Set(t.pk), new Set(t.fk)));
          lines.push('');
        });
      }
      lines.push('');
    }

    const erdTables = activeTables || normResult?.tables3NF || [];
    const relInfo = extractErdRelationships(erdTables);
    lines.push(`## 7. Entity Relationship Diagram (${stageLabel})`);
    lines.push('```mermaid');
    lines.push(generateMermaidERD(erdTables, state.columns, state.rawData));
    lines.push('```');
    if (relInfo.edges.length > 0) {
      lines.push('');
      lines.push('### Status Relasi & Kardinalitas');
      lines.push('| Entitas Induk (1) | Status Relasi | Entitas Anak (N / 1) | Kolom Kunci |');
      lines.push('| --- | :---: | --- | --- |');
      relInfo.edges.forEach(e => {
        lines.push(`| ${e.parentTable} | **${e.cardinality}** | ${e.childTable} | \`${e.column}\` |`);
      });
      relInfo.manyToManyBridges.forEach(b => {
        lines.push(`- **Catatan M:N:** ${b.summary}`);
      });
    }
    lines.push('');

    lines.push(`## 8. Kueri SQL DDL (${(state.sqlDialect || 'mysql').toUpperCase()})`);
    lines.push('```sql');
    lines.push(
      generateSQL(erdTables, state.columns, state.rawData, {
        dialect: state.sqlDialect || 'mysql',
        includeInserts: state.includeInsertSql !== false,
        stageLabel
      }).trim()
    );
    lines.push('```');

    return lines.join('\n') + '\n';
  }

  return {
    sanitizeIdentifier,
    sanitizeMermaidId,
    inferColumnType,
    projectUniqueRows,
    topologicalSortTables,
    generateSQL,
    extractErdRelationships,
    generateMermaidERD,
    resolveLabelBoxOverlaps,
    generateDBML,
    generateMarkdownReport
  };
});
