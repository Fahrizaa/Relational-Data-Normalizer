(function (root, factory) {
  const exportsObj = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  }
  if (root) {
    root.RDN = root.RDN || {};
    root.RDN.State = exportsObj;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SESSION_STORAGE_KEY = 'rdn_saved_session_v2';

  const MOCK_NOTA_DATA = {
    primaryKeys: ['NoNota', 'KodeBarang'],
    columns: [
      'NoNota',
      'Tanggal',
      'KodePelanggan',
      'NamaPelanggan',
      'KodeBarang',
      'NamaBarang',
      'HargaSatuan',
      'Jumlah'
    ],
    data: [
      ['N-001', '2026-03-28', 'C-01', 'Budi Santoso', 'B-10', 'Kopi Susu', 18000, 2],
      ['N-001', '2026-03-28', 'C-01', 'Budi Santoso', 'B-12', 'Roti Bakar', 15000, 1],
      ['N-002', '2026-03-29', 'C-02', 'Siti Aminah', 'B-10', 'Kopi Susu', 18000, 3],
      ['N-003', '2026-03-30', 'C-01', 'Budi Santoso', 'B-15', 'Teh Tarik', 12000, 2]
    ],
    fds: [
      { lhs: ['NoNota'], rhs: ['Tanggal', 'KodePelanggan', 'NamaPelanggan'] },
      { lhs: ['KodePelanggan'], rhs: ['NamaPelanggan'] },
      { lhs: ['KodeBarang'], rhs: ['NamaBarang', 'HargaSatuan'] },
      { lhs: ['NoNota', 'KodeBarang'], rhs: ['Jumlah'] }
    ],
    suggestedTables3NF: [
      {
        name: 'Tabel_Barang',
        description: 'Data master katalog produk dan harga satuan',
        primaryKeys: ['KodeBarang'],
        foreignKeys: [],
        columns: ['KodeBarang', 'NamaBarang', 'HargaSatuan']
      },
      {
        name: 'Tabel_Pelanggan',
        description: 'Data master identitas pelanggan',
        primaryKeys: ['KodePelanggan'],
        foreignKeys: [],
        columns: ['KodePelanggan', 'NamaPelanggan']
      },
      {
        name: 'Tabel_Nota_Penjualan',
        description: 'Data transaksi nota penjualan dengan referensi ke pelanggan',
        primaryKeys: ['NoNota'],
        foreignKeys: ['KodePelanggan'],
        columns: ['NoNota', 'Tanggal', 'KodePelanggan']
      },
      {
        name: 'Tabel_Detail_Nota',
        description: 'Detail item belanja per nota dengan kunci komposit (NoNota, KodeBarang)',
        primaryKeys: ['NoNota', 'KodeBarang'],
        foreignKeys: ['NoNota', 'KodeBarang'],
        columns: ['NoNota', 'KodeBarang', 'Jumlah']
      }
    ]
  };

  const MOCK_GAJI_DATA = {
    primaryKeys: ['NIP', 'Periode'],
    columns: [
      'NIP',
      'Periode',
      'NamaKaryawan',
      'KodeJabatan',
      'NamaJabatan',
      'GajiPokok',
      'Tunjangan',
      'Potongan',
      'TotalGaji'
    ],
    data: [
      ['PG-001', '2026-09', 'Ayu Lestari', 'JB-01', 'Analis Data', 7500000, 1250000, 350000, 8400000],
      ['PG-002', '2026-09', 'Raka Pratama', 'JB-02', 'Staf Keuangan', 6500000, 900000, 250000, 7150000],
      ['PG-003', '2026-09', 'Dina Maharani', 'JB-01', 'Analis Data', 7500000, 1100000, 300000, 8300000],
      ['PG-001', '2026-10', 'Ayu Lestari', 'JB-01', 'Analis Data', 7500000, 1350000, 350000, 8500000]
    ],
    fds: [
      { lhs: ['NIP'], rhs: ['NamaKaryawan', 'KodeJabatan', 'NamaJabatan'] },
      { lhs: ['KodeJabatan'], rhs: ['NamaJabatan', 'GajiPokok'] },
      { lhs: ['NIP', 'Periode'], rhs: ['Tunjangan', 'Potongan', 'TotalGaji'] }
    ],
    suggestedTables3NF: [
      {
        name: 'Tabel_Jabatan',
        description: 'Data master jabatan beserta standar gaji pokok',
        primaryKeys: ['KodeJabatan'],
        foreignKeys: [],
        columns: ['KodeJabatan', 'NamaJabatan', 'GajiPokok']
      },
      {
        name: 'Tabel_Karyawan',
        description: 'Data master identitas pegawai beserta kode jabatannya',
        primaryKeys: ['NIP'],
        foreignKeys: ['KodeJabatan'],
        columns: ['NIP', 'NamaKaryawan', 'KodeJabatan']
      },
      {
        name: 'Tabel_Slip_Gaji',
        description: 'Rincian pembayaran gaji periodik per karyawan',
        primaryKeys: ['NIP', 'Periode'],
        foreignKeys: ['NIP'],
        columns: ['NIP', 'Periode', 'Tunjangan', 'Potongan', 'TotalGaji']
      }
    ]
  };

  const MOCK_KRS_DATA = {
    primaryKeys: ['NIM', 'KodeMK', 'Semester'],
    columns: [
      'NIM',
      'NamaMhs',
      'Jurusan',
      'KodeMK',
      'NamaMK',
      'SKS',
      'Semester',
      'KodeDosen',
      'NamaDosen',
      'NilaiAngka',
      'NilaiHuruf'
    ],
    data: [
      ['2401001', 'Nadia Putri', 'Informatika', 'IF201', 'Basis Data', 3, '2026-1', 'D-01', 'Dr. Hendra Wijaya', 88.5, 'A'],
      ['2401001', 'Nadia Putri', 'Informatika', 'IF204', 'Struktur Data', 3, '2026-1', 'D-02', 'Ir. Maya Sari', 81.0, 'A-'],
      ['2401002', 'Farhan Akbar', 'Sistem Informasi', 'IF201', 'Basis Data', 3, '2026-1', 'D-01', 'Dr. Hendra Wijaya', 76.5, 'B+'],
      ['2401002', 'Farhan Akbar', 'Sistem Informasi', 'IF205', 'Jaringan Komputer', 2, '2026-1', 'D-03', 'Bambang Kusuma, M.T.', 84.0, 'A-'],
      ['2401003', 'Rina Oktavia', 'Informatika', 'IF201', 'Basis Data', 3, '2026-2', 'D-01', 'Dr. Hendra Wijaya', 91.25, 'A']
    ],
    fds: [
      { lhs: ['NIM'], rhs: ['NamaMhs', 'Jurusan'] },
      { lhs: ['KodeMK'], rhs: ['NamaMK', 'SKS'] },
      { lhs: ['KodeDosen'], rhs: ['NamaDosen'] },
      { lhs: ['NIM', 'KodeMK', 'Semester'], rhs: ['KodeDosen', 'NilaiAngka', 'NilaiHuruf'] }
    ],
    suggestedTables3NF: [
      {
        name: 'Tabel_Mahasiswa',
        description: 'Data master mahasiswa beserta program studi/jurusan',
        primaryKeys: ['NIM'],
        foreignKeys: [],
        columns: ['NIM', 'NamaMhs', 'Jurusan']
      },
      {
        name: 'Tabel_Mata_Kuliah',
        description: 'Data master katalog mata kuliah dan bobot SKS',
        primaryKeys: ['KodeMK'],
        foreignKeys: [],
        columns: ['KodeMK', 'NamaMK', 'SKS']
      },
      {
        name: 'Tabel_Dosen',
        description: 'Data master dosen pengampu',
        primaryKeys: ['KodeDosen'],
        foreignKeys: [],
        columns: ['KodeDosen', 'NamaDosen']
      },
      {
        name: 'Tabel_Nilai_KRS',
        description: 'Data transaksi pengambilan mata kuliah dan capaian nilai mahasiswa',
        primaryKeys: ['NIM', 'KodeMK', 'Semester'],
        foreignKeys: ['NIM', 'KodeMK', 'KodeDosen'],
        columns: ['NIM', 'KodeMK', 'Semester', 'KodeDosen', 'NilaiAngka', 'NilaiHuruf']
      }
    ]
  };

  const MOCK_BCNF_DATA = {
    primaryKeys: ['NIM', 'MataKuliah'],
    columns: ['NIM', 'MataKuliah', 'DosenPengampu'],
    data: [
      ['2401001', 'Basis Data', 'Dr. Hendra'],
      ['2401002', 'Basis Data', 'Dr. Hendra'],
      ['2401001', 'Algoritma', 'Ir. Maya'],
      ['2401003', 'Basis Data', 'Prof. Santoso']
    ],
    fds: [
      { lhs: ['NIM', 'MataKuliah'], rhs: ['DosenPengampu'] },
      { lhs: ['DosenPengampu'], rhs: ['MataKuliah'] }
    ],
    suggestedTables3NF: [
      {
        name: 'Tabel_Bimbingan_Kelas',
        description: 'Setiap mahasiswa mengambil 1 dosen per mata kuliah, dan setiap dosen hanya mengajar 1 mata kuliah (memenuhi 3NF tetapi melanggar BCNF)',
        primaryKeys: ['NIM', 'MataKuliah'],
        foreignKeys: [],
        columns: ['NIM', 'MataKuliah', 'DosenPengampu']
      }
    ]
  };

  function createInitialState() {
    return {
      apiKey: '',
      fileB64: null,
      fileMimeType: null,
      fileName: '',
      fileSize: 0,
      isSimulatedData: false,
      rawData: [],
      columns: [],
      fds: [],
      primaryKeys: [],
      suggestedTables3NF: [],
      tables2NF: [],
      tables3NF: [],
      tablesBCNF: [],
      normResult: null,
      maxStepReached: 2,
      currentStep: 1,
      keyDisplayMode: 'academic', // 'academic' (PK+FK) | 'compact' (FK only)
      sqlDialect: 'mysql', // 'mysql' | 'postgresql' | 'sqlite'
      includeInsertSql: true,
      useBcnfForExport: false
    };
  }

  function serializeProject(state) {
    return JSON.stringify(
      {
        version: '2.0',
        savedAt: new Date().toISOString(),
        isSimulatedData: Boolean(state.isSimulatedData),
        columns: state.columns || [],
        rawData: state.rawData || [],
        fds: state.fds || [],
        primaryKeys: state.primaryKeys || [],
        suggestedTables3NF: state.suggestedTables3NF || [],
        keyDisplayMode: state.keyDisplayMode || 'academic',
        sqlDialect: state.sqlDialect || 'mysql',
        includeInsertSql: state.includeInsertSql !== false,
        useBcnfForExport: Boolean(state.useBcnfForExport)
      },
      null,
      2
    );
  }

  function deserializeProject(jsonString) {
    const parsed = typeof jsonString === 'string' ? JSON.parse(jsonString) : jsonString;
    if (!parsed || !Array.isArray(parsed.columns) || !Array.isArray(parsed.rawData)) {
      throw new Error('Format berkas proyek tidak valid (harus memuat columns dan rawData).');
    }
    const columns = parsed.columns.map(c => String(c).trim()).filter(Boolean);
    const rawData = parsed.rawData
      .filter(Array.isArray)
      .map(row => columns.map((_, i) => (row[i] === undefined || row[i] === null ? '' : row[i])));
    const fds = Array.isArray(parsed.fds)
      ? parsed.fds
          .filter(fd => fd && Array.isArray(fd.lhs) && Array.isArray(fd.rhs))
          .map(fd => ({
            lhs: fd.lhs.map(s => String(s).trim()).filter(c => columns.includes(c)),
            rhs: fd.rhs.map(s => String(s).trim()).filter(c => columns.includes(c))
          }))
          .filter(fd => fd.lhs.length > 0 && fd.rhs.length > 0)
      : [];
    const primaryKeys = Array.isArray(parsed.primaryKeys)
      ? parsed.primaryKeys.filter(k => columns.includes(k))
      : [];

    return {
      isSimulatedData: Boolean(parsed.isSimulatedData),
      columns,
      rawData,
      fds,
      primaryKeys,
      suggestedTables3NF: Array.isArray(parsed.suggestedTables3NF) ? parsed.suggestedTables3NF : [],
      keyDisplayMode: parsed.keyDisplayMode === 'compact' ? 'compact' : 'academic',
      sqlDialect: ['mysql', 'postgresql', 'sqlite'].includes(parsed.sqlDialect) ? parsed.sqlDialect : 'mysql',
      includeInsertSql: parsed.includeInsertSql !== false,
      useBcnfForExport: Boolean(parsed.useBcnfForExport)
    };
  }

  function saveSessionToStorage(state) {
    if (typeof localStorage === 'undefined') return false;
    if (!state || !Array.isArray(state.columns) || state.columns.length === 0) return false;
    try {
      localStorage.setItem(SESSION_STORAGE_KEY, serializeProject(state));
      return true;
    } catch {
      return false;
    }
  }

  function loadSessionFromStorage() {
    if (typeof localStorage === 'undefined') return null;
    try {
      const raw = localStorage.getItem(SESSION_STORAGE_KEY);
      if (!raw) return null;
      return deserializeProject(raw);
    } catch {
      return null;
    }
  }

  function clearSessionStorage() {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
  }

  return {
    SESSION_STORAGE_KEY,
    MOCK_NOTA_DATA,
    MOCK_GAJI_DATA,
    MOCK_KRS_DATA,
    MOCK_BCNF_DATA,
    createInitialState,
    serializeProject,
    deserializeProject,
    saveSessionToStorage,
    loadSessionFromStorage,
    clearSessionStorage
  };
});
