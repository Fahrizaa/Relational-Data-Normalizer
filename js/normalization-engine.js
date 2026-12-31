(function (root, factory) {
  const exportsObj = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  }
  if (root) {
    root.RDN = root.RDN || {};
    root.RDN.Engine = exportsObj;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function unique(arr) {
    return [...new Set(arr)];
  }

  function arraysEqualSet(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    const sa = unique(a);
    const sb = unique(b);
    if (sa.length !== sb.length) return false;
    return sa.every(x => sb.includes(x));
  }

  function isSubset(sub, sup) {
    return sub.every(x => sup.includes(x));
  }

  function isProperSubset(sub, sup) {
    return sub.length > 0 && sub.length < sup.length && isSubset(sub, sup);
  }

  function orderByColumns(attrs, columns) {
    const set = new Set(attrs);
    return columns.filter(c => set.has(c));
  }

  /**
   * Membersihkan daftar FD agar hanya memuat atribut valid dan membuang bagian trivial (A -> A).
   */
  function normalizeFDs(fds, validColumns) {
    if (!Array.isArray(fds)) return [];
    const colSet = new Set(validColumns || []);
    const merged = new Map();

    fds.forEach(fd => {
      if (!fd || !Array.isArray(fd.lhs) || !Array.isArray(fd.rhs)) return;
      const lhs = unique(fd.lhs.map(s => String(s).trim()).filter(c => colSet.has(c)));
      const rhs = unique(fd.rhs.map(s => String(s).trim()).filter(c => colSet.has(c) && !lhs.includes(c)));
      if (lhs.length === 0 || rhs.length === 0) return;

      const key = [...lhs].sort().join('\u0001');
      if (!merged.has(key)) {
        merged.set(key, { lhs: orderByColumns(lhs, validColumns), rhs: [] });
      }
      const entry = merged.get(key);
      entry.rhs = orderByColumns(unique([...entry.rhs, ...rhs]), validColumns);
    });

    return [...merged.values()].filter(fd => fd.lhs.length > 0 && fd.rhs.length > 0);
  }

  /**
   * Menghitung Attribute Closure (X+) dari himpunan atribut attrs terhadap daftar FD.
   */
  function computeClosure(attrs, fds) {
    const closure = new Set(attrs || []);
    let changed = true;
    while (changed) {
      changed = false;
      for (const fd of fds || []) {
        if (fd.lhs.length > 0 && fd.lhs.every(a => closure.has(a))) {
          for (const r of fd.rhs) {
            if (!closure.has(r)) {
              closure.add(r);
              changed = true;
            }
          }
        }
      }
    }
    return [...closure];
  }

  /**
   * Menemukan seluruh Candidate Keys minimal untuk skema (columns, fds).
   */
  function findCandidateKeys(columns, fds) {
    if (!Array.isArray(columns) || columns.length === 0) return [];
    const cleanFDs = normalizeFDs(fds, columns);
    if (cleanFDs.length === 0) return [[...columns]];

    const lhsSet = new Set();
    const rhsSet = new Set();
    cleanFDs.forEach(fd => {
      fd.lhs.forEach(a => lhsSet.add(a));
      fd.rhs.forEach(a => rhsSet.add(a));
    });

    // Atribut yang tidak pernah muncul di RHS wajib ada di setiap Candidate Key
    const mustHave = columns.filter(c => !rhsSet.has(c));
    // Atribut yang muncul di LHS dan RHS berpotensi melengkapi kunci
    const both = columns.filter(c => lhsSet.has(c) && rhsSet.has(c));

    const isSuperkey = attrs => {
      const cl = computeClosure(attrs, cleanFDs);
      return columns.every(c => cl.includes(c));
    };

    if (mustHave.length > 0 && isSuperkey(mustHave)) {
      return [orderByColumns(mustHave, columns)];
    }

    const keys = [];
    const maxKeys = 16;
    const pool = both.length > 0 ? both : columns.filter(c => !mustHave.includes(c));

    // BFS berdasarkan ukuran subset tambahan agar selalu menemukan kunci minimal dahulu
    const queue = [[]];
    const visited = new Set(['']);
    let steps = 0;
    const maxSteps = 4096;

    while (queue.length > 0 && keys.length < maxKeys && steps < maxSteps) {
      steps++;
      const extra = queue.shift();
      const candidate = orderByColumns([...mustHave, ...extra], columns);

      // Pangkas jika sudah merupakan superset dari candidate key yang ditemukan
      if (keys.some(k => isSubset(k, candidate))) continue;

      if (candidate.length > 0 && isSuperkey(candidate)) {
        keys.push(candidate);
        continue;
      }

      const lastIdx = extra.length > 0 ? pool.indexOf(extra[extra.length - 1]) : -1;
      for (let i = lastIdx + 1; i < pool.length; i++) {
        const nextExtra = [...extra, pool[i]];
        const sig = nextExtra.join('\u0001');
        if (!visited.has(sig)) {
          visited.add(sig);
          queue.push(nextExtra);
        }
      }
    }

    return keys.length > 0 ? keys : [[...columns]];
  }

  /**
   * Menghitung Minimal / Canonical Cover dari himpunan FD.
   */
  function computeMinimalCover(fds, validColumns) {
    const cleanFDs = normalizeFDs(fds, validColumns);

    // 1. Pecah RHS menjadi atribut tunggal (singleton)
    let singletons = [];
    cleanFDs.forEach(fd => {
      fd.rhs.forEach(r => {
        if (!fd.lhs.includes(r)) {
          singletons.push({ lhs: [...fd.lhs], rhs: [r] });
        }
      });
    });

    // 2. Hilangkan atribut extraneous pada LHS
    singletons = singletons.map(fd => {
      let lhs = [...fd.lhs];
      if (lhs.length > 1) {
        let reduced = true;
        while (reduced && lhs.length > 1) {
          reduced = false;
          for (let i = 0; i < lhs.length; i++) {
            const withoutAttr = lhs.filter((_, idx) => idx !== i);
            const cl = computeClosure(withoutAttr, singletons);
            if (cl.includes(fd.rhs[0])) {
              lhs = withoutAttr;
              reduced = true;
              break;
            }
          }
        }
      }
      return { lhs, rhs: [...fd.rhs] };
    });

    // Deduplikasi singleton setelah reduksi LHS
    const seenSig = new Set();
    singletons = singletons.filter(fd => {
      const sig = `${[...fd.lhs].sort().join(',')}->${fd.rhs[0]}`;
      if (seenSig.has(sig)) return false;
      seenSig.add(sig);
      return true;
    });

    // 3. Hilangkan FD yang redundan
    const minimalSingletons = [];
    for (let i = 0; i < singletons.length; i++) {
      const current = singletons[i];
      const others = [...minimalSingletons, ...singletons.slice(i + 1)];
      const cl = computeClosure(current.lhs, others);
      if (!cl.includes(current.rhs[0])) {
        minimalSingletons.push(current);
      }
    }

    // 4. Gabungkan kembali FD dengan LHS identik
    const canonicalFDs = normalizeFDs(minimalSingletons, validColumns);
    return { canonicalFDs, singletons: minimalSingletons };
  }

  /**
   * Memvalidasi Primary Key yang dipilih pengguna terhadap FD aktif dan keunikan data aktual.
   */
  function validatePrimaryKey(selectedPKs, columns, fds, rows) {
    const pk = unique((selectedPKs || []).filter(c => columns.includes(c)));
    const cleanFDs = normalizeFDs(fds, columns);
    const candidateKeys = findCandidateKeys(columns, cleanFDs);
    const messages = [];

    if (pk.length === 0) {
      return {
        isValid: false,
        status: 'invalid',
        isUniqueInData: false,
        isSuperkey: false,
        isMinimal: false,
        missingAttrs: [...columns],
        duplicateSamples: [],
        candidateKeys,
        messages: ['Belum ada Primary Key yang dipilih.']
      };
    }

    // 1. Uji keunikan pada data aktual
    const pkIndices = pk.map(c => columns.indexOf(c));
    const seen = new Map();
    const duplicateSamples = [];
    (rows || []).forEach((row, idx) => {
      if (!Array.isArray(row) || row.every(v => String(v ?? '').trim() === '')) return;
      const keyVal = pkIndices.map(i => String(row[i] ?? '').trim()).join(' | ');
      if (seen.has(keyVal)) {
        if (!duplicateSamples.includes(keyVal)) duplicateSamples.push(keyVal);
      } else {
        seen.set(keyVal, idx);
      }
    });
    const isUniqueInData = duplicateSamples.length === 0;
    if (!isUniqueInData) {
      messages.push(
        `Nilai Primary Key [${pk.join(', ')}] tidak unik pada data aktual (duplikat ditemukan pada: ${duplicateSamples.slice(0, 3).join(', ')}).`
      );
    }

    // 2. Uji apakah PK merupakan superkey berdasarkan FD
    const closure = computeClosure(pk, cleanFDs);
    const missingAttrs = columns.filter(c => !closure.includes(c));
    const isSuperkey = cleanFDs.length === 0 ? true : missingAttrs.length === 0;

    if (cleanFDs.length > 0 && !isSuperkey) {
      messages.push(
        `Berdasarkan daftar FD aktif, [${pk.join(', ')}] belum menentukan atribut: ${missingAttrs.join(', ')}. Tambahkan kolom ke PK atau lengkapi FD.`
      );
    }

    // 3. Uji apakah PK minimal (bukan superkey yang kelebihan kolom)
    let isMinimal = true;
    if (cleanFDs.length > 0 && isSuperkey && pk.length > 1) {
      for (let i = 0; i < pk.length; i++) {
        const sub = pk.filter((_, idx) => idx !== i);
        const subCl = computeClosure(sub, cleanFDs);
        if (columns.every(c => subCl.includes(c))) {
          isMinimal = false;
          messages.push(
            `Primary Key masih mengandung atribut berlebih: subset [${sub.join(', ')}] sebenarnya sudah cukup menentukan seluruh kolom.`
          );
          break;
        }
      }
    }

    let status = 'valid';
    if (!isUniqueInData || !isSuperkey) status = 'invalid';
    else if (!isMinimal) status = 'warning';

    if (status === 'valid') {
      messages.push(
        `Primary Key [${pk.join(', ')}] valid: unik pada data aktual dan merupakan Candidate Key minimal (menentukan seluruh ${columns.length} kolom).`
      );
    }

    return {
      isValid: status === 'valid',
      status,
      isUniqueInData,
      isSuperkey,
      isMinimal,
      missingAttrs,
      duplicateSamples,
      candidateKeys,
      messages
    };
  }

  /**
   * Mendeteksi anomali konkret (Redundansi, Update, Insert, Delete Anomaly)
   * dari tabel universal (1NF) menggunakan data aktual & FD.
   */
  function detectAnomalies(columns, rows, primaryKeys, fds) {
    const cleanFDs = normalizeFDs(fds, columns);
    const pk = unique((primaryKeys || []).filter(c => columns.includes(c)));
    const items = [];

    if (!columns.length || !cleanFDs.length) {
      return { hasAnomalies: false, items: [] };
    }

    // Identifikasi FD pelanggar 2NF/3NF (determinan bukan superkey global)
    const problematicFDs = cleanFDs.filter(fd => {
      const cl = computeClosure(fd.lhs, cleanFDs);
      const isGlobalSuperkey = columns.every(c => cl.includes(c));
      const hasNonPkRhs = fd.rhs.some(r => !pk.includes(r));
      return !isGlobalSuperkey && hasNonPkRhs;
    });

    if (problematicFDs.length === 0) {
      return {
        hasAnomalies: false,
        items: [
          {
            type: 'clean',
            title: 'Tidak Ditemukan Anomali Struktural Mayor',
            severity: 'ok',
            summary: 'Seluruh determinan FD pada tabel ini sudah merupakan superkey.',
            detail: 'Tabel sudah bebas dari ketergantungan parsial maupun transitif.'
          }
        ]
      };
    }

    // Cari contoh nyata di data untuk Redundansi & Update Anomaly
    let foundRedundancy = false;
    let foundDelete = false;

    for (const fd of problematicFDs) {
      const lhsIndices = fd.lhs.map(c => columns.indexOf(c));
      const rhsNonPk = fd.rhs.filter(r => !pk.includes(r));
      if (rhsNonPk.length === 0) continue;

      const freqMap = new Map();
      (rows || []).forEach(row => {
        const keyVal = lhsIndices.map(i => `${columns[i]}="${row[i] ?? ''}"`).join(', ');
        if (!freqMap.has(keyVal)) freqMap.set(keyVal, []);
        freqMap.get(keyVal).push(row);
      });

      const repeatedEntries = [...freqMap.entries()].filter(([, list]) => list.length > 1);
      const singletonEntries = [...freqMap.entries()].filter(([, list]) => list.length === 1);

      if (!foundRedundancy && repeatedEntries.length > 0) {
        foundRedundancy = true;
        const [sampleKey, sampleRows] = repeatedEntries[0];
        const sampleRhsVals = rhsNonPk
          .slice(0, 2)
          .map(c => `${c}="${sampleRows[0][columns.indexOf(c)] ?? ''}"`)
          .join(', ');

        items.push({
          type: 'redundancy',
          title: 'Redundansi Data',
          severity: 'warning',
          summary: `Nilai ${rhsNonPk.join(', ')} tertulis berulang sebanyak ${sampleRows.length} kali untuk ${sampleKey}.`,
          detail: `Akibat ketergantungan ${fd.lhs.join(', ')} → ${rhsNonPk.join(', ')}, data (${sampleRhsVals}) harus diduplikasi di setiap baris terkait.`
        });

        items.push({
          type: 'update',
          title: 'Update Anomaly (Anomali Pembaruan)',
          severity: 'danger',
          summary: `Mengubah ${rhsNonPk[0]} untuk ${sampleKey} wajib memperbarui ${sampleRows.length} baris sekaligus.`,
          detail: `Jika hanya satu baris yang diperbarui dan baris lain terlewat, basis data akan menyimpan nilai ${rhsNonPk[0]} yang saling bertentangan (inkonsisten).`
        });
      }

      if (!foundDelete && singletonEntries.length > 0) {
        foundDelete = true;
        const [singleKey, singleRows] = singletonEntries[0];
        const sampleVal = rhsNonPk
          .slice(0, 2)
          .map(c => `${c}="${singleRows[0][columns.indexOf(c)] ?? ''}"`)
          .join(', ');

        items.push({
          type: 'delete',
          title: 'Delete Anomaly (Anomali Penghapusan)',
          severity: 'danger',
          summary: `Menghapus 1 baris transaksi dengan ${singleKey} akan melenyapkan informasi ${sampleVal} secara permanen.`,
          detail: `Karena entitas ${fd.lhs.join(', ')} hanya muncul pada 1 baris transaksi, informasi master ikut terhapus saat transaksi dihapus.`
        });
      }
    }

    // Insert Anomaly (selalu relevan jika ada entitas master tertanam di tabel transaksi)
    const firstProb = problematicFDs[0];
    const otherPkCols = pk.filter(k => !firstProb.lhs.includes(k));
    items.push({
      type: 'insert',
      title: 'Insert Anomaly (Anomali Penyisipan)',
      severity: 'warning',
      summary: `Tidak dapat menyimpan data master baru (${firstProb.lhs.join(', ')}, ${firstProb.rhs.slice(0, 2).join(', ')}) tanpa menyertakan transaksi.`,
      detail:
        otherPkCols.length > 0
          ? `Kolom Primary Key [${otherPkCols.join(', ')}] tidak boleh bernilai NULL, sehingga entitas baru tidak bisa dicatat sebelum ada transaksi.`
          : `Data entitas bergantung pada keberadaan baris utama sehingga tidak dapat dicatat secara independen.`
    });

    return { hasAnomalies: true, items };
  }

  /* =========================================================
     PENAMAAN SEMANTIK TABEL
     ========================================================= */
  function findSemanticMeta(pks, cols, semanticHints = []) {
    if (Array.isArray(semanticHints) && semanticHints.length > 0) {
      // 1. Cocok tepat pada Primary Keys
      const exactPk = semanticHints.find(
        h => Array.isArray(h.primaryKeys) && arraysEqualSet(h.primaryKeys, pks)
      );
      if (exactPk && exactPk.name) {
        return { name: exactPk.name, description: exactPk.description || '' };
      }

      // 2. Cocok berdasarkan overlap kolom >= 75%
      let bestMatch = null;
      let bestScore = 0;
      semanticHints.forEach(h => {
        if (!h || !h.name || !Array.isArray(h.columns) || h.columns.length === 0) return;
        const overlap = cols.filter(c => h.columns.includes(c)).length;
        const score = overlap / Math.max(cols.length, h.columns.length);
        if (score >= 0.75 && score > bestScore) {
          bestScore = score;
          bestMatch = h;
        }
      });
      if (bestMatch) {
        return { name: bestMatch.name, description: bestMatch.description || '' };
      }
    }

    const pkStr = pks.join('_').toLowerCase();
    const colStr = cols.join('_').toLowerCase();

    if (pks.length > 1) {
      if (colStr.includes('nota')) return { name: 'Tabel_Detail_Nota', description: '' };
      if (colStr.includes('gaji')) return { name: 'Tabel_Slip_Gaji', description: '' };
      if (colStr.includes('nilai') || colStr.includes('krs') || colStr.includes('semester')) {
        return { name: 'Tabel_Nilai_KRS', description: '' };
      }
      return { name: `Tabel_Transaksi_${pks.slice(0, 2).join('_')}`, description: '' };
    }

    if (/(barang|produk|item|sku)/i.test(pkStr)) return { name: 'Tabel_Barang', description: '' };
    if (/(pelanggan|customer|member|pembeli)/i.test(pkStr)) return { name: 'Tabel_Pelanggan', description: '' };
    if (/(nota|faktur|invoice|order|transaksi)/i.test(pkStr)) return { name: 'Tabel_Nota_Penjualan', description: '' };
    if (/(jabatan|posisi|divisi|departemen)/i.test(pkStr)) return { name: 'Tabel_Jabatan', description: '' };
    if (/(karyawan|pegawai|nip)/i.test(pkStr)) return { name: 'Tabel_Karyawan', description: '' };
    if (/(dosen|pengampu|guru)/i.test(pkStr)) return { name: 'Tabel_Dosen', description: '' };
    if (/(mahasiswa|mhs|nim|siswa)/i.test(pkStr)) return { name: 'Tabel_Mahasiswa', description: '' };
    if (/(mk|matkul|mata_kuliah|course|pelajaran)/i.test(pkStr)) return { name: 'Tabel_Mata_Kuliah', description: '' };
    if (/(supplier|pemasok|vendor)/i.test(pkStr)) return { name: 'Tabel_Supplier', description: '' };
    if (/(kategori|category|jenis)/i.test(pkStr)) return { name: 'Tabel_Kategori', description: '' };

    return { name: `Tabel_${pks.join('_')}`, description: '' };
  }

  function ensureUniqueTableNames(tables) {
    const used = new Map();
    tables.forEach(t => {
      const base = t.name;
      const key = base.toLowerCase();
      if (!used.has(key)) {
        used.set(key, 1);
      } else {
        const count = used.get(key) + 1;
        used.set(key, count);
        t.name = `${base}_${count}`;
      }
    });
    return tables;
  }

  /* =========================================================
     TAHAP 2NF: ELIMINASI PARTIAL DEPENDENCIES
     ========================================================= */
  function normalizeTo2NF(columns, primaryKeys, fds, semanticHints = []) {
    const cleanFDs = normalizeFDs(fds, columns);
    const pk = orderByColumns(unique((primaryKeys || []).filter(c => columns.includes(c))), columns);
    const tables = [];
    const steps = [];

    if (pk.length <= 1) {
      const meta = findSemanticMeta(pk, columns, semanticHints);
      tables.push({
        name: meta.name || 'Tabel_Utama_2NF',
        description:
          meta.description ||
          'Primary Key tunggal sehingga tidak terdapat ketergantungan parsial (sudah memenuhi 2NF).',
        pk: [...pk],
        fk: [],
        pfk: [],
        cols: [...columns],
        references: []
      });
      steps.push({
        type: 'already_2nf',
        summary: `Primary Key hanya terdiri dari 1 atribut [${pk.join(', ')}], sehingga tidak mungkin terjadi Partial Dependency. Tabel langsung memenuhi 2NF.`
      });
      resolveKeysAndReferences(tables);
      return { tables, steps };
    }

    // Bangkitkan seluruh proper subset dari PK (urut dari ukuran terkecil ke terbesar)
    const subsets = [];
    const n = pk.length;
    for (let mask = 1; mask < (1 << n) - 1; mask++) {
      const sub = [];
      for (let bit = 0; bit < n; bit++) {
        if (mask & (1 << bit)) sub.push(pk[bit]);
      }
      subsets.push(sub);
    }
    subsets.sort((a, b) => a.length - b.length);

    const extractedNonPk = new Set();
    const partialGroups = [];

    for (const sub of subsets) {
      const cl = computeClosure(sub, cleanFDs);
      // Ambil atribut non-PK pada closure yang belum diambil oleh subset yang lebih kecil
      const depNonPk = orderByColumns(
        cl.filter(c => !pk.includes(c) && !extractedNonPk.has(c)),
        columns
      );

      if (depNonPk.length > 0) {
        depNonPk.forEach(c => extractedNonPk.add(c));
        const cols = orderByColumns([...sub, ...depNonPk], columns);
        const meta = findSemanticMeta(sub, cols, semanticHints);
        partialGroups.push({
          lhs: sub,
          rhs: depNonPk,
          cols,
          name: meta.name,
          description: `Dekomposisi 2NF: memisahkan ketergantungan parsial [${sub.join(', ')}] → [${depNonPk.join(', ')}]`
        });

        steps.push({
          type: 'split_partial',
          lhs: [...sub],
          rhs: [...depNonPk],
          targetTable: meta.name,
          summary: `Partial Dependency terdeteksi: [${sub.join(', ')}] (bagian dari PK komposit) menentukan [${depNonPk.join(', ')}]. Dipisahkan ke ${meta.name}.`
        });
      }
    }

    partialGroups.forEach(pg => {
      tables.push({
        name: pg.name,
        description: pg.description,
        pk: [...pg.lhs],
        fk: [],
        pfk: [],
        cols: [...pg.cols],
        references: []
      });
    });

    // Sisa kolom membentuk tabel transaksi utama 2NF
    const remainingCols = orderByColumns(
      unique([...pk, ...columns.filter(c => !extractedNonPk.has(c))]),
      columns
    );
    const mainMeta = findSemanticMeta(pk, remainingCols, semanticHints);
    tables.push({
      name: mainMeta.name || 'Tabel_Transaksi_2NF',
      description:
        partialGroups.length > 0
          ? 'Tabel transaksi utama 2NF dengan atribut yang bergantung penuh (Full Functional Dependency) pada PK komposit.'
          : 'Tidak ditemukan Partial Dependency; seluruh atribut non-key bergantung penuh pada PK komposit.',
      pk: [...pk],
      fk: [],
      pfk: [],
      cols: remainingCols,
      references: []
    });

    if (partialGroups.length === 0) {
      steps.push({
        type: 'already_2nf',
        summary: 'Seluruh atribut non-key bergantung penuh pada keseluruhan Primary Key komposit. Tabel sudah memenuhi 2NF.'
      });
    }

    ensureUniqueTableNames(tables);
    resolveKeysAndReferences(tables);
    return { tables, steps };
  }

  /* =========================================================
     TAHAP 3NF: ELIMINASI TRANSITIVE DEPENDENCIES (DETERMINISTIK)
     ========================================================= */
  function projectFDsOntoTable(tableCols, allFDs, columns) {
    const colSet = new Set(tableCols);
    const projected = [];

    // Ambil FD dari minimal cover / allFDs yang LHS-nya ada di tableCols
    allFDs.forEach(fd => {
      if (fd.lhs.every(a => colSet.has(a))) {
        const cl = computeClosure(fd.lhs, allFDs);
        const rhsInTable = orderByColumns(
          cl.filter(c => colSet.has(c) && !fd.lhs.includes(c)),
          columns
        );
        if (rhsInTable.length > 0) {
          projected.push({ lhs: [...fd.lhs], rhs: rhsInTable });
        }
      }
    });

    return normalizeFDs(projected, tableCols);
  }

  function normalizeTo3NF(tables2NF, columns, primaryKeys, fds, semanticHints = []) {
    const cleanFDs = normalizeFDs(fds, columns);
    const { canonicalFDs } = computeMinimalCover(cleanFDs, columns);
    const allWorkingFDs = canonicalFDs.length > 0 ? canonicalFDs : cleanFDs;

    // Salin tabel dari 2NF agar tidak memutasi input
    let currentTables = tables2NF.map(t => ({
      name: t.name,
      description: t.description,
      pk: [...t.pk],
      fk: [],
      pfk: [],
      cols: [...t.cols],
      references: []
    }));

    const steps = [];
    const createdMasters = [];
    let guard = 0;
    let changed = true;

    while (changed && guard < 30) {
      changed = false;
      guard++;

      for (let tIdx = 0; tIdx < currentTables.length; tIdx++) {
        const table = currentTables[tIdx];
        const tableFDs = projectFDsOntoTable(table.cols, allWorkingFDs, columns);
        if (tableFDs.length === 0) continue;

        const tableCandKeys = findCandidateKeys(table.cols, tableFDs);
        const primeAttrs = new Set(tableCandKeys.flat());
        table.pk.forEach(k => primeAttrs.add(k));

        // Cari pelanggaran 3NF: X -> Y di mana X bukan superkey tabel DAN ada atribut non-prime di Y
        let violation = null;
        for (const fd of tableFDs) {
          const lhsCl = computeClosure(fd.lhs, tableFDs);
          const isSuperkey = table.cols.every(c => lhsCl.includes(c));
          if (isSuperkey) continue;

          // Ambil seluruh atribut non-prime dalam closure fd.lhs pada tabel ini agar rantai transitif multi-hop
          // (mis. KodePelanggan -> KodeKota -> NamaKota) ikut terbawa lalu dipecah bersih pada iterasi berikutnya
          const nonPrimeRhs = fd.rhs.filter(a => !primeAttrs.has(a) && !fd.lhs.includes(a));
          if (nonPrimeRhs.length > 0) {
            violation = { lhs: [...fd.lhs], rhs: orderByColumns(nonPrimeRhs, columns) };
            break;
          }
        }

        if (violation) {
          changed = true;
          const newCols = orderByColumns(unique([...violation.lhs, ...violation.rhs]), columns);

          // Cek apakah tabel master dengan PK yang sama sudah ada
          let existingMaster =
            currentTables.find(t => t !== table && arraysEqualSet(t.pk, violation.lhs)) ||
            createdMasters.find(t => arraysEqualSet(t.pk, violation.lhs));

          let masterName;
          if (existingMaster) {
            existingMaster.cols = orderByColumns(unique([...existingMaster.cols, ...newCols]), columns);
            masterName = existingMaster.name;
          } else {
            const meta = findSemanticMeta(violation.lhs, newCols, semanticHints);
            masterName = meta.name;
            const newMaster = {
              name: masterName,
              description:
                meta.description ||
                `Dekomposisi 3NF: memisahkan ketergantungan transitif [${violation.lhs.join(', ')}] → [${violation.rhs.join(', ')}]`,
              pk: [...violation.lhs],
              fk: [],
              pfk: [],
              cols: newCols,
              references: []
            };
            createdMasters.push(newMaster);
            currentTables.unshift(newMaster);
          }

          // Hapus atribut RHS dari tabel asal, pertahankan LHS sebagai Foreign Key
          table.cols = table.cols.filter(c => !violation.rhs.includes(c) || violation.lhs.includes(c));
          // Perbarui deskripsi dan nama semantik tabel asal setelah kolom transitif dipisah
          const updatedMeta = findSemanticMeta(table.pk, table.cols, semanticHints);
          if (updatedMeta.name) table.name = updatedMeta.name;
          if (updatedMeta.description) table.description = updatedMeta.description;

          steps.push({
            type: 'split_transitive',
            sourceTable: table.name,
            lhs: [...violation.lhs],
            rhs: [...violation.rhs],
            targetTable: masterName,
            summary: `Transitive Dependency pada ${table.name}: [${table.pk.join(', ')}] → [${violation.lhs.join(', ')}] → [${violation.rhs.join(', ')}]. Dipisahkan ke ${masterName}, sedangkan [${violation.lhs.join(', ')}] tetap di ${table.name} sebagai Foreign Key.`
          });

          break; // ulangi scan dari awal setelah modifikasi
        }
      }
    }

    // Perbarui nama semantik final (terutama tabel dari 2NF yang belum berubah)
    currentTables.forEach(t => {
      const meta = findSemanticMeta(t.pk, t.cols, semanticHints);
      if (meta.name) t.name = meta.name;
      if (meta.description) t.description = meta.description;
    });

    // Buang tabel yang seluruh kolomnya sudah menjadi subset persis dari tabel lain dengan PK sama
    const deduped = [];
    currentTables.forEach(t => {
      const dup = deduped.find(d => arraysEqualSet(d.cols, t.cols) && arraysEqualSet(d.pk, t.pk));
      if (!dup) deduped.push(t);
    });

    if (steps.length === 0) {
      steps.push({
        type: 'already_3nf',
        summary: 'Tidak ditemukan Transitive Dependency pada tabel-tabel hasil 2NF. Skema sudah memenuhi Third Normal Form (3NF).'
      });
    }

    ensureUniqueTableNames(deduped);
    resolveKeysAndReferences(deduped);

    // Urutkan tampilan: tabel master (tanpa FK) dahulu, lalu tabel anak/transaksi
    deduped.sort((a, b) => a.fk.length - b.fk.length || a.pk.length - b.pk.length);

    return { tables: deduped, steps };
  }

  /* =========================================================
     TAHAP BCNF: BOYCE-CODD NORMAL FORM CHECK & DECOMPOSITION
     ========================================================= */
  function checkAndNormalizeBCNF(tables3NF, columns, fds, semanticHints = []) {
    const cleanFDs = normalizeFDs(fds, columns);
    const { canonicalFDs } = computeMinimalCover(cleanFDs, columns);
    const workingFDs = canonicalFDs.length > 0 ? canonicalFDs : cleanFDs;

    let currentTables = tables3NF.map(t => ({
      name: t.name,
      description: t.description,
      pk: [...t.pk],
      fk: [],
      pfk: [],
      cols: [...t.cols],
      references: []
    }));

    const violations = [];
    let guard = 0;
    let changed = true;

    while (changed && guard < 25) {
      changed = false;
      guard++;

      for (let i = 0; i < currentTables.length; i++) {
        const table = currentTables[i];
        const tableFDs = projectFDsOntoTable(table.cols, workingFDs, columns);
        if (tableFDs.length === 0) continue;

        // Cari FD non-trivial X -> Y di tabel ini di mana X bukan superkey tabel
        let viol = null;
        for (const fd of tableFDs) {
          const lhsCl = computeClosure(fd.lhs, tableFDs);
          const isSuperkey = table.cols.every(c => lhsCl.includes(c));
          if (!isSuperkey) {
            const rhsClean = fd.rhs.filter(a => !fd.lhs.includes(a));
            if (rhsClean.length > 0) {
              viol = { lhs: [...fd.lhs], rhs: rhsClean };
              break;
            }
          }
        }

        if (viol) {
          changed = true;
          const t1Cols = orderByColumns(unique([...viol.lhs, ...viol.rhs]), columns);
          const t2Cols = orderByColumns(
            table.cols.filter(c => !viol.rhs.includes(c) || viol.lhs.includes(c)),
            columns
          );

          const t1Meta = findSemanticMeta(viol.lhs, t1Cols, semanticHints);
          const t2FDs = projectFDsOntoTable(t2Cols, workingFDs, columns);
          const t2Keys = findCandidateKeys(t2Cols, t2FDs);
          const t2Pk = t2Keys[0] || t2Cols;
          const t2Meta = findSemanticMeta(t2Pk, t2Cols, semanticHints);

          const t1 = {
            name: t1Meta.name,
            description: `Dekomposisi BCNF: determinan [${viol.lhs.join(', ')}] menjadi Primary Key untuk [${viol.rhs.join(', ')}].`,
            pk: [...viol.lhs],
            fk: [],
            pfk: [],
            cols: t1Cols,
            references: []
          };

          const t2 = {
            name: t2Meta.name !== t1.name ? t2Meta.name : `${table.name}_BCNF`,
            description: `Sisa relasi dari ${table.name} setelah eliminasi pelanggaran BCNF.`,
            pk: [...t2Pk],
            fk: [],
            pfk: [],
            cols: t2Cols,
            references: []
          };

          violations.push({
            sourceTable: table.name,
            lhs: [...viol.lhs],
            rhs: [...viol.rhs],
            resultingTables: [t1.name, t2.name],
            summary: `Pelanggaran BCNF pada ${table.name}: [${viol.lhs.join(', ')}] → [${viol.rhs.join(', ')}], padahal [${viol.lhs.join(', ')}] bukan superkey. Dipecah menjadi ${t1.name} dan ${t2.name}.`
          });

          currentTables.splice(i, 1, t1, t2);
          break;
        }
      }
    }

    ensureUniqueTableNames(currentTables);
    resolveKeysAndReferences(currentTables);
    currentTables.sort((a, b) => a.fk.length - b.fk.length || a.pk.length - b.pk.length);

    return {
      isAlreadyBCNF: violations.length === 0,
      violations,
      tables: currentTables
    };
  }

  /* =========================================================
     VERIFIKASI LOSSLESS JOIN (CHASE ALGORITHM) & DEPENDENCY PRESERVATION
     ========================================================= */
  function verifyDecompositionProperties(tables, columns, fds) {
    const cleanFDs = normalizeFDs(fds, columns);
    const { singletons } = computeMinimalCover(cleanFDs, columns);

    // 1. Attribute Preservation
    const coveredCols = new Set(tables.flatMap(t => t.cols));
    const missingColumns = columns.filter(c => !coveredCols.has(c));
    const isAttributePreserving = missingColumns.length === 0;

    // 2. Lossless Join via Chase (Tableau) Algorithm
    let isLosslessJoin = false;
    if (tables.length > 0 && columns.length > 0) {
      const m = tables.length;
      const n = columns.length;
      const tableau = tables.map((t, rIdx) =>
        columns.map((col, cIdx) => (t.cols.includes(col) ? `a_${cIdx}` : `b_${rIdx}_${cIdx}`))
      );

      let changed = true;
      let iter = 0;
      while (changed && iter < 100) {
        changed = false;
        iter++;
        for (const fd of cleanFDs) {
          const lhsIndices = fd.lhs.map(c => columns.indexOf(c));
          const rhsIndices = fd.rhs.map(c => columns.indexOf(c));

          for (let r1 = 0; r1 < m; r1++) {
            for (let r2 = r1 + 1; r2 < m; r2++) {
              const sameLhs = lhsIndices.every(cIdx => tableau[r1][cIdx] === tableau[r2][cIdx]);
              if (!sameLhs) continue;

              for (const cIdx of rhsIndices) {
                const v1 = tableau[r1][cIdx];
                const v2 = tableau[r2][cIdx];
                if (v1 === v2) continue;

                // Prioritaskan simbol a_j (distinguished symbol)
                const winner = v1.startsWith('a_') ? v1 : v2.startsWith('a_') ? v2 : v1 < v2 ? v1 : v2;
                const loser = winner === v1 ? v2 : v1;

                for (let r = 0; r < m; r++) {
                  if (tableau[r][cIdx] === loser) {
                    tableau[r][cIdx] = winner;
                    changed = true;
                  }
                }
              }
            }
          }
        }
      }

      isLosslessJoin = tableau.some(row => row.every(sym => sym.startsWith('a_')));
    }

    // 3. Dependency Preservation
    const unpreservedFDs = [];
    for (const fd of singletons) {
      let result = new Set(fd.lhs);
      let changed = true;
      while (changed) {
        changed = false;
        for (const t of tables) {
          const inter = [...result].filter(c => t.cols.includes(c));
          if (inter.length === 0) continue;
          const cl = computeClosure(inter, cleanFDs).filter(c => t.cols.includes(c));
          for (const attr of cl) {
            if (!result.has(attr)) {
              result.add(attr);
              changed = true;
            }
          }
        }
      }
      if (!result.has(fd.rhs[0])) {
        unpreservedFDs.push(fd);
      }
    }

    const isDependencyPreserving = unpreservedFDs.length === 0;

    return {
      isAttributePreserving,
      missingColumns,
      isLosslessJoin,
      isDependencyPreserving,
      unpreservedFDs
    };
  }

  /* =========================================================
     PENETAPAN STATUS PK, FK, PK+FK & REFERENSI ANTAR TABEL
     ========================================================= */
  function resolveKeysAndReferences(tables) {
    const singlePkMasters = tables.filter(t => Array.isArray(t.pk) && t.pk.length === 1);

    tables.forEach(t => {
      const pk = unique(Array.isArray(t.pk) ? t.pk : []);
      const fk = [];
      const references = [];

      // 1. Cek kolom yang merujuk pada tabel master single-PK
      t.cols.forEach(col => {
        const parentMaster = singlePkMasters.find(m => m !== t && m.pk[0] === col);
        if (parentMaster) {
          if (!fk.includes(col)) fk.push(col);
          if (!references.some(r => r.column === col && r.refTable === parentMaster.name)) {
            references.push({
              column: col,
              refTable: parentMaster.name,
              refColumn: col
            });
          }
        }
      });

      t.pk = pk;
      t.fk = unique(fk);
      t.pfk = pk.filter(k => t.fk.includes(k));
      t.purePk = pk.filter(k => !t.fk.includes(k));
      t.pureFk = t.fk.filter(k => !pk.includes(k));
      t.references = references;
    });

    return tables;
  }

  /**
   * Titik masuk utama menjalankan seluruh pipeline normalisasi (2NF, 3NF, BCNF, Anomali & Verifikasi).
   */
  function runFullNormalization(columns, primaryKeys, fds, rows = [], semanticHints = []) {
    const cleanFDs = normalizeFDs(fds, columns);
    const candidateKeys = findCandidateKeys(columns, cleanFDs);
    const pkValidation = validatePrimaryKey(primaryKeys, columns, cleanFDs, rows);
    const minimalCover = computeMinimalCover(cleanFDs, columns);
    const anomalies = detectAnomalies(columns, rows, primaryKeys, cleanFDs);

    const res2NF = normalizeTo2NF(columns, primaryKeys, cleanFDs, semanticHints);
    const res3NF = normalizeTo3NF(res2NF.tables, columns, primaryKeys, cleanFDs, semanticHints);
    const resBCNF = checkAndNormalizeBCNF(res3NF.tables, columns, cleanFDs, semanticHints);

    const verification3NF = verifyDecompositionProperties(res3NF.tables, columns, cleanFDs);
    const verificationBCNF = verifyDecompositionProperties(resBCNF.tables, columns, cleanFDs);

    return {
      candidateKeys,
      pkValidation,
      minimalCover,
      anomalies,
      tables2NF: res2NF.tables,
      steps2NF: res2NF.steps,
      tables3NF: res3NF.tables,
      steps3NF: res3NF.steps,
      bcnf: resBCNF,
      verification3NF,
      verificationBCNF
    };
  }

  return {
    normalizeFDs,
    computeClosure,
    findCandidateKeys,
    computeMinimalCover,
    validatePrimaryKey,
    detectAnomalies,
    normalizeTo2NF,
    normalizeTo3NF,
    checkAndNormalizeBCNF,
    verifyDecompositionProperties,
    resolveKeysAndReferences,
    runFullNormalization
  };
});
