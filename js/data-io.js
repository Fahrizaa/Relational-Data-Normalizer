(function (root, factory) {
  const exportsObj = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  }
  if (root) {
    root.RDN = root.RDN || {};
    root.RDN.DataIO = exportsObj;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /**
   * Deteksi delimiter terbaik (tab, titik koma, atau koma) dengan menghitung
   * konsistensi jumlah pemisah di luar tanda kutip pada 5 baris pertama.
   */
  function detectDelimiter(text) {
    const candidates = ['\t', ';', ','];
    const sampleLines = String(text || '')
      .replace(/^\uFEFF/, '')
      .split(/\r\n|\n|\r/)
      .filter(l => l.trim().length > 0)
      .slice(0, 6);

    if (sampleLines.length === 0) return ',';

    let bestDelim = ',';
    let bestScore = -1;

    candidates.forEach(delim => {
      const counts = sampleLines.map(line => {
        let count = 0;
        let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          if (ch === '"') {
            if (inQuotes && line[i + 1] === '"') {
              i++;
            } else {
              inQuotes = !inQuotes;
            }
          } else if (!inQuotes && ch === delim) {
            count++;
          }
        }
        return count;
      });

      const first = counts[0];
      if (first === 0) return;
      const consistentLines = counts.filter(c => c === first).length;
      const score = consistentLines * 100 + first;
      if (score > bestScore) {
        bestScore = score;
        bestDelim = delim;
      }
    });

    return bestDelim;
  }

  /**
   * Parser CSV / TSV / Paste-from-Excel berstandar RFC-4180.
   */
  function parseDelimitedText(text, explicitDelimiter) {
    const cleanText = String(text || '').replace(/^\uFEFF/, '').trim();
    if (!cleanText) {
      throw new Error('Teks tabel kosong. Tempel data CSV/TSV atau pilih berkas terlebih dahulu.');
    }

    const delimiter = explicitDelimiter || detectDelimiter(cleanText);
    const rows = [];
    let currentRow = [];
    let currentField = '';
    let inQuotes = false;

    for (let i = 0; i < cleanText.length; i++) {
      const ch = cleanText[i];
      const next = cleanText[i + 1];

      if (inQuotes) {
        if (ch === '"') {
          if (next === '"') {
            currentField += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          currentField += ch;
        }
      } else {
        if (ch === '"' && currentField.length === 0) {
          inQuotes = true;
        } else if (ch === delimiter) {
          currentRow.push(currentField.trim());
          currentField = '';
        } else if (ch === '\r' && next === '\n') {
          currentRow.push(currentField.trim());
          rows.push(currentRow);
          currentRow = [];
          currentField = '';
          i++;
        } else if (ch === '\n' || ch === '\r') {
          currentRow.push(currentField.trim());
          rows.push(currentRow);
          currentRow = [];
          currentField = '';
        } else {
          currentField += ch;
        }
      }
    }

    currentRow.push(currentField.trim());
    if (currentRow.some(cell => cell !== '')) {
      rows.push(currentRow);
    }

    const nonEmptyRows = rows.filter(r => r.some(cell => cell !== ''));
    if (nonEmptyRows.length < 2) {
      throw new Error('Minimal diperlukan 1 baris header kolom dan 1 baris data.');
    }

    const rawHeader = nonEmptyRows[0];
    const maxCols = Math.max(...nonEmptyRows.map(r => r.length));
    const usedNames = new Set();
    const columns = [];

    for (let i = 0; i < maxCols; i++) {
      let baseName = String(rawHeader[i] || '').trim() || `Kolom_${i + 1}`;
      let candidate = baseName;
      let suffix = 2;
      while (usedNames.has(candidate.toLowerCase())) {
        candidate = `${baseName}_${suffix++}`;
      }
      usedNames.add(candidate.toLowerCase());
      columns.push(candidate);
    }

    const data = nonEmptyRows.slice(1).map(row =>
      columns.map((_, idx) => {
        const val = row[idx] !== undefined ? row[idx] : '';
        return coerceCellValue(val);
      })
    );

    return { columns, data, delimiter };
  }

  function coerceCellValue(val) {
    const str = String(val === undefined || val === null ? '' : val).trim();
    if (str === '') return '';
    // Pertahankan angka berawalan 0 (mis. "0012", NIM/kode) sebagai string
    if (/^0\d+$/.test(str)) return str;
    if (/^-?\d+(\.\d+)?$/.test(str)) {
      const num = Number(str);
      if (Number.isFinite(num)) return num;
    }
    return str;
  }

  function isFormattedNumericString(str) {
    const s = str.trim();
    // Contoh: 15,000 atau Rp 15,000.00 atau 3,50
    if (/^(?:Rp\.?\s*|USD\s*|\$\s*)?-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/i.test(s)) return true;
    if (/^-?\d+,\d{1,2}$/.test(s)) return true;
    return false;
  }

  function splitMultiValue(val) {
    const str = String(val === undefined || val === null ? '' : val).trim();
    if (!str) return null;

    // Prioritas 1: pemisah eksplisit titik koma, pipa, atau baris baru
    if (/[;|\n]/.test(str)) {
      const parts = str.split(/[;|\n]+/).map(p => p.trim()).filter(Boolean);
      if (parts.length > 1) {
        const delim = str.includes('\n') ? 'newline' : str.includes(';') ? ';' : '|';
        return { parts, delimiter: delim };
      }
    }

    // Prioritas 2: pemisah koma yang bukan angka ribuan/desimal dan bukan gelar nama (mis. "Bambang, M.T.")
    if (str.includes(',') && !isFormattedNumericString(str)) {
      const rawParts = str.split(',').map(p => p.trim()).filter(Boolean);
      if (rawParts.length > 1) {
        const looksLikeDegree = rawParts.length === 2 && /^(?:S\.|M\.|Dr\.|Ir\.|Ph\.D|SE|SH|ST|MT|MM|M\.Kom|S\.Kom|M\.T\.|S\.T\.|A\.Md)/i.test(rawParts[1]);
        if (!looksLikeDegree) {
          return { parts: rawParts, delimiter: ',' };
        }
      }
    }

    return null;
  }

  /**
   * Mendeteksi seluruh sel yang berisi nilai majemuk (non-atomic / melanggar 1NF).
   */
  function detectNonAtomicCells(columns, rows) {
    const findings = [];
    if (!Array.isArray(columns) || !Array.isArray(rows)) return findings;

    rows.forEach((row, rowIndex) => {
      columns.forEach((col, colIndex) => {
        const val = row[colIndex];
        const split = splitMultiValue(val);
        if (split) {
          findings.push({
            rowIndex,
            colIndex,
            column: col,
            value: String(val),
            parts: split.parts,
            delimiter: split.delimiter
          });
        }
      });
    });

    return findings;
  }

  /**
   * Memecah baris yang memuat sel multi-nilai menjadi baris atomik (1NF).
   * Menggunakan produk kartesian per baris bila beberapa kolom sama-sama majemuk,
   * atau zip jika jumlah elemen majemuk antar kolom pada baris tersebut identik.
   */
  function atomizeTable(columns, rows, maxRows = 500) {
    const expanded = [];
    let atomizedCellsCount = 0;

    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      const cellOptions = columns.map((_, cIdx) => {
        const split = splitMultiValue(row[cIdx]);
        if (split) {
          atomizedCellsCount++;
          return split.parts.map(coerceCellValue);
        }
        return [row[cIdx]];
      });

      const multiCols = cellOptions.filter(opts => opts.length > 1);
      if (multiCols.length === 0) {
        expanded.push([...row]);
        continue;
      }

      // Jika semua kolom majemuk pada baris ini memiliki panjang sama (mis. "Kopi; Roti" dan "2; 1"),
      // pasangkan secara indeks (zip) agar tidak menghasilkan kombinasi silang yang salah!
      const firstLen = multiCols[0].length;
      const allSameLen = multiCols.length > 1 && multiCols.every(opts => opts.length === firstLen);

      if (allSameLen) {
        for (let k = 0; k < firstLen; k++) {
          if (expanded.length >= maxRows) break;
          expanded.push(cellOptions.map(opts => (opts.length > 1 ? opts[k] : opts[0])));
        }
      } else {
        // Produk kartesian untuk kolom majemuk dengan panjang berbeda
        let combos = [[]];
        for (const opts of cellOptions) {
          const nextCombos = [];
          for (const prefix of combos) {
            for (const val of opts) {
              if (nextCombos.length >= maxRows) break;
              nextCombos.push([...prefix, val]);
            }
            if (nextCombos.length >= maxRows) break;
          }
          combos = nextCombos;
        }
        for (const combo of combos) {
          if (expanded.length >= maxRows) break;
          expanded.push(combo);
        }
      }
    }

    return {
      columns: [...columns],
      rows: expanded,
      originalRowCount: rows.length,
      expandedRowCount: expanded.length,
      atomizedCellsCount
    };
  }

  /**
   * Menyusun representasi UNF nyata: mengelompokkan atribut Header (nilai tunggal per grup)
   * dan Repeating Group (nilai berulang per grup) berdasarkan data & FD/PK.
   */
  function buildUnfGroupedView(columns, rows, primaryKeys = [], fds = []) {
    if (!Array.isArray(columns) || columns.length === 0) {
      return { groupKey: null, headerCols: [], repeatingCols: [], groups: [], hasRepeatingGroup: false };
    }

    // Tentukan atribut pengelompok (group key) dari PK komposit atau kolom pertama yang berulang
    let groupKey = null;
    if (Array.isArray(primaryKeys) && primaryKeys.length > 1) {
      // Prioritaskan kolom PK yang berulang DAN menjadi determinan FD (mis. NoNota, NIP, NIM)
      const candidates = primaryKeys.filter(pk => columns.includes(pk));
      let bestCol = candidates[0] || null;
      let bestScore = -Infinity;

      candidates.forEach((pk, idx) => {
        const colIdx = columns.indexOf(pk);
        const distinct = new Set(rows.map(r => String(r[colIdx] ?? ''))).size;
        const repeats = distinct > 0 && distinct < rows.length;
        const fdOutCount = (fds || [])
          .filter(fd => Array.isArray(fd.lhs) && fd.lhs.length === 1 && fd.lhs[0] === pk)
          .reduce((acc, fd) => acc + (Array.isArray(fd.rhs) ? fd.rhs.length : 0), 0);

        const score = (repeats ? 100 : 0) + fdOutCount * 20 - idx * 2 - distinct * 0.5;
        if (score > bestScore) {
          bestScore = score;
          bestCol = pk;
        }
      });
      groupKey = bestCol;
    }

    if (!groupKey) {
      // Fallback: cari kolom pertama yang punya nilai berulang (indikasi grup header)
      for (let i = 0; i < columns.length; i++) {
        const distinct = new Set(rows.map(r => String(r[i] ?? ''))).size;
        if (distinct > 0 && distinct < rows.length) {
          groupKey = columns[i];
          break;
        }
      }
    }

    if (!groupKey) {
      return {
        groupKey: null,
        headerCols: [...columns],
        repeatingCols: [],
        groups: rows.map(r => ({
          header: Object.fromEntries(columns.map((c, i) => [c, r[i]])),
          items: []
        })),
        hasRepeatingGroup: false
      };
    }

    const groupKeyIdx = columns.indexOf(groupKey);
    const groupedMap = new Map();
    rows.forEach(row => {
      const k = String(row[groupKeyIdx] ?? '');
      if (!groupedMap.has(k)) groupedMap.set(k, []);
      groupedMap.get(k).push(row);
    });

    // Atribut yang selalu bernilai tunggal dalam setiap grup -> Header; yang bervariasi -> Repeating Group
    const headerCols = [groupKey];
    const repeatingCols = [];

    columns.forEach((col, cIdx) => {
      if (col === groupKey) return;
      let variesWithinGroup = false;
      for (const groupRows of groupedMap.values()) {
        if (groupRows.length <= 1) continue;
        const vals = new Set(groupRows.map(r => String(r[cIdx] ?? '')));
        if (vals.size > 1) {
          variesWithinGroup = true;
          break;
        }
      }
      // Jika FD menyatakan groupKey -> col, prioritaskan sebagai header jika tidak bervariasi
      if (variesWithinGroup) {
        repeatingCols.push(col);
      } else {
        headerCols.push(col);
      }
    });

    const groups = [];
    for (const groupRows of groupedMap.values()) {
      const firstRow = groupRows[0];
      const header = {};
      headerCols.forEach(col => {
        header[col] = firstRow[columns.indexOf(col)];
      });
      const items = groupRows.map(r => {
        const obj = {};
        repeatingCols.forEach(col => {
          obj[col] = r[columns.indexOf(col)];
        });
        return obj;
      });
      groups.push({ header, items });
    }

    return {
      groupKey,
      headerCols,
      repeatingCols,
      groups,
      hasRepeatingGroup: repeatingCols.length > 0 && groups.some(g => g.items.length > 1)
    };
  }

  /**
   * Deteksi kandidat Functional Dependencies (FD) secara lokal dari data tabel (tanpa API key).
   */
  function discoverFunctionalDependencies(columns, rows) {
    if (!Array.isArray(columns) || columns.length < 2 || !Array.isArray(rows) || rows.length < 2) {
      return {
        fds: [],
        suggestedPK: columns && columns.length ? [columns[0]] : [],
        confidenceNote: 'Data terlalu sedikit untuk mendeteksi FD secara otomatis (minimal 2 baris dan 2 kolom).'
      };
    }

    const colCount = columns.length;
    const isLikelyMeasure = name =>
      /(harga|jumlah|qty|kuantitas|total|gaji|tunjangan|potongan|nilai|ipk|sks|skor|subtotal|diskon|berat|umur)/i.test(
        name
      );
    const isLikelyIdentifier = name =>
      /(^id$|_id$|^id_|kode|kd_|no_|nomor|nota|nim|nip|nik|sku|trx|faktur|invoice|periode|semester|tanggal|tgl)/i.test(
        name
      );

    function holdsFD(lhsIndices, rhsIndex) {
      const map = new Map();
      for (const row of rows) {
        const key = lhsIndices.map(i => String(row[i] ?? '').trim()).join('\u0001');
        const val = String(row[rhsIndex] ?? '').trim();
        if (map.has(key) && map.get(key) !== val) {
          return false;
        }
        map.set(key, val);
      }
      return true;
    }

    function distinctCount(indices) {
      const set = new Set();
      for (const row of rows) {
        set.add(indices.map(i => String(row[i] ?? '').trim()).join('\u0001'));
      }
      return set.size;
    }

    // Urutkan kolom kandidat determinan: identifier dahulu, bukan kolom measure/konstan
    const colStats = columns.map((name, idx) => ({
      name,
      idx,
      distinct: distinctCount([idx]),
      isId: isLikelyIdentifier(name),
      isMeasure: isLikelyMeasure(name)
    }));

    const hasIdentifierCol = colStats.some(s => s.isId);
    const singleLhsMap = new Map(); // colIdx -> Set(rhsIdx)
    const coveredPairs = new Set(); // "lhsIdx->rhsIdx"

    // 1. Cari FD 1-kolom (X -> Y)
    for (const s of colStats) {
      // Abaikan kolom konstan (1 nilai unik) agar tidak mendeterminasi segalanya secara palsu
      if (s.distinct <= 1) continue;
      // Abaikan kolom measure murni sebagai determinan jika ada kolom ID
      if (s.isMeasure && hasIdentifierCol) continue;
      // Jika baris sedikit (<6), hindari kolom non-ID yang kebetulan unik semua bila ada kolom ID
      if (rows.length < 6 && !s.isId && hasIdentifierCol && s.distinct === rows.length) continue;

      for (let rhsIdx = 0; rhsIdx < colCount; rhsIdx++) {
        if (rhsIdx === s.idx) continue;
        // Jika kolom RHS juga ID unik yang menentukan balik (1:1), hanya izinkan ID -> non-ID atau yang muncul lebih kiri
        const rhsStat = colStats[rhsIdx];
        if (!s.isId && rhsStat.isId && s.distinct === rhsStat.distinct) continue;
        if (s.isId && rhsStat.isId && s.distinct === rows.length && rhsStat.distinct === rows.length && s.idx > rhsIdx) {
          continue;
        }
        // Jangan biarkan kolom ID yang punya nilai unik penuh memicu FD ke atribut detail jika sudah ada grup yang lebih kecil,
        // kecuali memang single PK
        if (holdsFD([s.idx], rhsIdx)) {
          if (!singleLhsMap.has(s.idx)) singleLhsMap.set(s.idx, new Set());
          singleLhsMap.get(s.idx).add(rhsIdx);
          coveredPairs.add(`${s.idx}->${rhsIdx}`);
        }
      }
    }

    const fds = [];
    for (const [lhsIdx, rhsSet] of singleLhsMap.entries()) {
      const rhsArr = [...rhsSet].map(i => columns[i]);
      if (rhsArr.length > 0) {
        fds.push({ lhs: [columns[lhsIdx]], rhs: rhsArr });
      }
    }

    // 2. Cari FD komposit 2-kolom (A, B -> C) untuk atribut yang belum ditentukan oleh 1-kolom
    const determinedBySingle = new Set();
    for (const rhsSet of singleLhsMap.values()) {
      rhsSet.forEach(i => determinedBySingle.add(i));
    }

    // Tentukan kandidat PK (single unique ID dahulu; jika tidak ada, cari pasangan ID komposit unik)
    let suggestedPK = [];
    const singleUniqueIds = colStats.filter(s => s.distinct === rows.length && s.isId);
    if (singleUniqueIds.length > 0) {
      suggestedPK = [singleUniqueIds[0].name];
    } else {
      // Cari kombinasi 2 kolom (utamakan ID) yang unik
      const candidatePool = colStats
        .filter(s => s.distinct > 1 && (!s.isMeasure || !hasIdentifierCol))
        .sort((a, b) => Number(b.isId) - Number(a.isId) || a.idx - b.idx);

      outer: for (let i = 0; i < candidatePool.length; i++) {
        for (let j = i + 1; j < candidatePool.length; j++) {
          const a = candidatePool[i].idx;
          const b = candidatePool[j].idx;
          if (distinctCount([a, b]) === rows.length) {
            suggestedPK = [columns[a], columns[b]];
            // Tambahkan FD (a, b) -> sisa kolom yang belum ditentukan oleh a atau b sendiri
            const extraRhs = [];
            for (let rhsIdx = 0; rhsIdx < colCount; rhsIdx++) {
              if (rhsIdx === a || rhsIdx === b) continue;
              if (coveredPairs.has(`${a}->${rhsIdx}`) || coveredPairs.has(`${b}->${rhsIdx}`)) continue;
              if (holdsFD([a, b], rhsIdx)) {
                extraRhs.push(columns[rhsIdx]);
              }
            }
            if (extraRhs.length > 0) {
              fds.push({ lhs: [columns[a], columns[b]], rhs: extraRhs });
            }
            break outer;
          }
        }
      }
    }

    if (suggestedPK.length === 0) {
      const anyUnique = colStats.find(s => s.distinct === rows.length);
      suggestedPK = anyUnique ? [anyUnique.name] : [columns[0]];
    }

    const confidenceNote =
      rows.length < 4
        ? `Ditemukan ${fds.length} kandidat FD dari ${rows.length} baris. Karena sampel baris sedikit, mohon tinjau dan sesuaikan FD sesuai aturan bisnis nyata.`
        : `Ditemukan ${fds.length} kandidat FD dari ${rows.length} baris data secara lokal.`;

    return { fds, suggestedPK, confidenceNote };
  }

  return {
    detectDelimiter,
    parseDelimitedText,
    coerceCellValue,
    detectNonAtomicCells,
    atomizeTable,
    buildUnfGroupedView,
    discoverFunctionalDependencies
  };
});
