(function () {
  'use strict';

  const { State, DataIO, Engine, Exporters, Gemini } = window.RDN;

  let globalState = State.createInitialState();
  let analyzeController = null;
  let loadingTimer = null;
  let erdRenderSeq = 0;
  let currentMermaidCode = '';
  let currentDbmlCode = '';
  let activeModalResolve = null;
  let lastModalTrigger = null;
  let modelListLoadedForKey = '';

  const SAMPLE_CSV_WITH_MULTIVALUE = [
    'NoNota,Tanggal,KodePelanggan,NamaPelanggan,KodeBarang,NamaBarang,HargaSatuan,Jumlah',
    'N-001,2026-05-01,C-01,Budi Santoso,B-10; B-12,Kopi Susu; Roti Bakar,18000; 15000,2; 1',
    'N-002,2026-05-02,C-02,Siti Aminah,B-10,Kopi Susu,18000,3',
    'N-003,2026-05-03,C-01,Budi Santoso,B-15,Teh Tarik,12000,2'
  ].join('\n');

  document.addEventListener('DOMContentLoaded', () => {
    initMermaid();
    restoreApiKey();
    checkSavedSession();
    setupEventListeners();
    updateStepperUI();
  });

  function initMermaid() {
    if (typeof window.mermaid !== 'undefined') {
      try {
        window.mermaid.initialize({
          startOnLoad: false,
          theme: 'base',
          htmlLabels: false,
          securityLevel: 'loose',
          themeVariables: {
            primaryColor: '#F8F7F4',
            primaryTextColor: '#18181B',
            primaryBorderColor: '#18181B',
            lineColor: '#1D4ED8',
            secondaryColor: '#FFFFFF',
            tertiaryColor: '#F2F0EB',
            edgeLabelBackground: '#FFFFFF',
            fontFamily: 'IBM Plex Sans, sans-serif',
            fontSize: '13px'
          },
          er: {
            useMaxWidth: true,
            minEntityWidth: 140,
            entityPadding: 16
          }
        });
      } catch {
        // Fallback ditangani saat render
      }
    }
  }

  function restoreApiKey() {
    const savedPref = localStorage.getItem('gemini_model_pref') || 'auto-fast';
    globalState.geminiModelPref = savedPref;
    const modelSelect = document.getElementById('gemini-model-select');
    if (modelSelect) {
      ensureOptionSelected(modelSelect, savedPref);
    }

    const savedKey = localStorage.getItem('gemini_api_key');
    if (savedKey) {
      document.getElementById('api-key-input').value = savedKey;
      globalState.apiKey = savedKey;
      updateKeyBadge(true, 'Key Terpasang');
    } else {
      updateHeaderApiIndicator(false);
    }
    updateModelSelectionNote();
  }

  function ensureOptionSelected(selectEl, value) {
    const hasOpt = [...selectEl.options].some(o => o.value === value);
    if (!hasOpt && value && value !== 'auto-fast' && value !== 'auto-pro') {
      const grp = document.getElementById('gemini-discovered-models-group');
      if (grp) {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = `${value} (tersimpan)`;
        grp.appendChild(opt);
      }
    }
    selectEl.value = value;
  }

  function getFriendlyModelPrefLabel(pref) {
    if (!pref || pref === 'auto-fast') return 'Otomatis: Flash Terbaru';
    if (pref === 'auto-pro') return 'Otomatis: Pro Terbaru';
    return pref;
  }

  function updateModelSelectionNote() {
    const note = document.getElementById('model-select-note');
    const pref = globalState.geminiModelPref || 'auto-fast';
    if (note) {
      if (pref === 'auto-fast') {
        note.textContent = 'Mode Cepat memprioritaskan Gemini Flash versi terbaru di akun Anda (cepat & kuota lebih longgar).';
      } else if (pref === 'auto-pro') {
        note.textContent = 'Mode Akurasi Tinggi memprioritaskan Gemini Pro versi terbaru (lebih teliti untuk PDF/DFD rumit; otomatis fallback ke Flash bila kuota Pro penuh).';
      } else {
        note.textContent = `Model aktif ditetapkan ke "${pref}". Jika model ini sibuk atau mencapai batas kuota, sistem otomatis mencoba model cadangan.`;
      }
    }
    updateHeaderApiIndicator(Boolean(globalState.apiKey));
  }

  function updateHeaderApiIndicator(connected) {
    const pill = document.getElementById('header-api-status');
    const reminderText = document.getElementById('ai-key-reminder-text');
    const modelLabel = getFriendlyModelPrefLabel(globalState.geminiModelPref);
    if (pill) {
      pill.textContent = connected ? 'Terpasang' : 'Opsional';
      pill.className = `status-tag ${connected ? 'status-ok' : 'status-neutral'}`;
    }
    if (reminderText) {
      reminderText.textContent = connected
        ? `Gemini API Key terpasang (${modelLabel}). Anda siap mengunggah gambar nota atau PDF.`
        : 'Ekstraksi dokumen gambar/PDF membutuhkan Gemini API Key pribadi.';
    }
  }

  function checkSavedSession() {
    const saved = State.loadSessionFromStorage();
    if (saved && saved.columns.length > 0) {
      document.getElementById('restore-session-banner').classList.remove('hidden');
    }
  }

  function persistSession() {
    State.saveSessionToStorage(globalState);
  }

  /* =========================================================
     IN-PAGE CONFIRMATION MODAL (ZERO NATIVE BROWSER DIALOGS)
     ========================================================= */
  function openConfirmModal({ title, message, confirmLabel = 'Lanjutkan', cancelLabel = 'Batal', danger = false }) {
    return new Promise(resolve => {
      lastModalTrigger = document.activeElement;
      activeModalResolve = resolve;

      const backdrop = document.getElementById('app-modal-backdrop');
      const titleEl = document.getElementById('app-modal-title');
      const msgEl = document.getElementById('app-modal-message');
      const confirmBtn = document.getElementById('btn-modal-confirm');
      const cancelBtn = document.getElementById('btn-modal-cancel');

      titleEl.textContent = title;
      msgEl.textContent = message;
      confirmBtn.textContent = confirmLabel;
      cancelBtn.textContent = cancelLabel;
      confirmBtn.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;

      backdrop.classList.remove('hidden');
      confirmBtn.focus();
    });
  }

  function closeConfirmModal(accepted) {
    const backdrop = document.getElementById('app-modal-backdrop');
    if (backdrop.classList.contains('hidden')) return;
    backdrop.classList.add('hidden');

    const resolve = activeModalResolve;
    activeModalResolve = null;
    if (lastModalTrigger && typeof lastModalTrigger.focus === 'function') {
      lastModalTrigger.focus();
    }
    lastModalTrigger = null;
    if (resolve) resolve(Boolean(accepted));
  }

  function setAddColFormOpen(open) {
    const form = document.getElementById('add-col-inline-form');
    const trigger = document.getElementById('btn-add-col');
    const input = document.getElementById('new-col-name-input');
    form.classList.toggle('hidden', !open);
    trigger.setAttribute('aria-expanded', String(open));
    if (open) {
      input.value = '';
      input.focus();
    }
  }

  /* =========================================================
     API DRAWER (ACCESSIBLE TOGGLE + ESCAPE CLOSE)
     ========================================================= */
  function setApiDrawerOpen(open) {
    const drawer = document.getElementById('api-settings-drawer');
    const trigger = document.getElementById('btn-toggle-api-panel');
    drawer.classList.toggle('hidden', !open);
    trigger.setAttribute('aria-expanded', String(open));
    if (open) {
      document.getElementById('api-key-input').focus();
      const activeKey = globalState.apiKey || document.getElementById('api-key-input').value.trim();
      if (activeKey && modelListLoadedForKey !== activeKey) {
        refreshAvailableModels({ silent: true });
      }
    }
  }

  /* =========================================================
     EVENT LISTENERS
     ========================================================= */
  function setupEventListeners() {
    // API Key drawer
    document.getElementById('btn-toggle-api-panel').addEventListener('click', () => {
      const isHidden = document.getElementById('api-settings-drawer').classList.contains('hidden');
      setApiDrawerOpen(isHidden);
    });
    document.getElementById('btn-close-api-panel').addEventListener('click', () => {
      setApiDrawerOpen(false);
      document.getElementById('btn-toggle-api-panel').focus();
    });
    document.getElementById('btn-open-api-from-tab').addEventListener('click', () => {
      setApiDrawerOpen(true);
      scrollToCard('api-settings-drawer');
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        const modalBackdrop = document.getElementById('app-modal-backdrop');
        if (!modalBackdrop.classList.contains('hidden')) {
          closeConfirmModal(false);
          return;
        }
        const addColForm = document.getElementById('add-col-inline-form');
        if (!addColForm.classList.contains('hidden')) {
          setAddColFormOpen(false);
          document.getElementById('btn-add-col').focus();
          return;
        }
        const drawer = document.getElementById('api-settings-drawer');
        if (!drawer.classList.contains('hidden')) {
          setApiDrawerOpen(false);
          document.getElementById('btn-toggle-api-panel').focus();
        }
      }
    });

    // In-page confirmation modal events
    document.getElementById('btn-modal-confirm').addEventListener('click', () => closeConfirmModal(true));
    document.getElementById('btn-modal-cancel').addEventListener('click', () => closeConfirmModal(false));
    document.getElementById('btn-modal-close').addEventListener('click', () => closeConfirmModal(false));
    document.getElementById('app-modal-backdrop').addEventListener('click', e => {
      if (e.target.id === 'app-modal-backdrop') closeConfirmModal(false);
    });

    // Session actions
    document.getElementById('btn-save-project').addEventListener('click', downloadProjectFile);
    document.getElementById('btn-load-project').addEventListener('click', () => {
      document.getElementById('project-file-input').click();
    });
    document.getElementById('project-file-input').addEventListener('change', handleProjectFileImport);
    document.getElementById('btn-reset-session').addEventListener('click', handleResetSession);

    document.getElementById('btn-restore-session').addEventListener('click', () => {
      const saved = State.loadSessionFromStorage();
      if (saved) applyLoadedProject(saved, 'Sesi terakhir berhasil dipulihkan.');
      document.getElementById('restore-session-banner').classList.add('hidden');
    });
    document.getElementById('btn-dismiss-restore').addEventListener('click', () => {
      document.getElementById('restore-session-banner').classList.add('hidden');
    });

    // Clickable 6-step rail
    document.querySelectorAll('.step-btn[data-step]').forEach(btn => {
      btn.addEventListener('click', () => {
        const stepNum = Number(btn.dataset.step);
        const targetId = btn.dataset.target;
        const targetCard = document.getElementById(targetId);
        if (!targetCard || targetCard.classList.contains('hidden')) {
          showToast('Selesaikan tahap sebelumnya terlebih dahulu untuk membuka tahap ini.', 'info');
          return;
        }
        switchStep(stepNum);
        scrollToCard(targetId);
      });
    });

    // API key save & test
    document.getElementById('btn-save-key').addEventListener('click', () => {
      const key = document.getElementById('api-key-input').value.trim();
      if (!key) return showToast('Masukkan Gemini API Key terlebih dahulu.', 'error');
      try {
        localStorage.setItem('gemini_api_key', key);
        globalState.apiKey = key;
        Gemini.resetResolvedModel();
        updateKeyBadge(true, 'Key tersimpan');
        showToast('API key tersimpan di browser.', 'success');
      } catch {
        showToast('API key gagal disimpan. Periksa pengaturan browser Anda.', 'error');
      }
    });
    document.getElementById('btn-test-key').addEventListener('click', testApiKey);
    document.getElementById('btn-refresh-models').addEventListener('click', () => refreshAvailableModels({ force: true, silent: false }));
    document.getElementById('gemini-model-select').addEventListener('change', e => {
      const val = e.target.value || 'auto-fast';
      globalState.geminiModelPref = val;
      try {
        localStorage.setItem('gemini_model_pref', val);
      } catch {
        // ignore storage errors
      }
      updateModelSelectionNote();
      showToast(`Preferensi model diatur ke: ${getFriendlyModelPrefLabel(val)}.`, 'info');
    });

    // Step 1: Demos
    document.getElementById('btn-demo-nota').addEventListener('click', () => loadDemoData(State.MOCK_NOTA_DATA, 'Nota Retail'));
    document.getElementById('btn-demo-gaji').addEventListener('click', () => loadDemoData(State.MOCK_GAJI_DATA, 'Slip Gaji'));
    document.getElementById('btn-demo-krs').addEventListener('click', () => loadDemoData(State.MOCK_KRS_DATA, 'KRS & Nilai Mahasiswa'));
    document.getElementById('btn-demo-bcnf').addEventListener('click', () => loadDemoData(State.MOCK_BCNF_DATA, 'Pelanggaran BCNF'));

    // Step 1: Input tabs
    document.querySelectorAll('.tab-btn[data-tab]').forEach(tab => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.tab;
        document.querySelectorAll('.tab-btn').forEach(t => {
          const active = t === tab;
          t.classList.toggle('active', active);
          t.setAttribute('aria-selected', String(active));
        });
        document.querySelectorAll('.tab-panel').forEach(p => {
          p.classList.toggle('hidden', p.id !== target);
        });
      });
    });

    // Step 1: AI File upload
    const dropZone = document.getElementById('drop-zone');
    const fileInput = document.getElementById('file-input');
    dropZone.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', e => handleFileUpload(e.target.files[0]));
    dropZone.addEventListener('dragover', e => {
      e.preventDefault();
      dropZone.classList.add('drag-over');
    });
    dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
    dropZone.addEventListener('drop', e => {
      e.preventDefault();
      dropZone.classList.remove('drag-over');
      handleFileUpload(e.dataTransfer.files[0]);
    });
    document.getElementById('btn-analyze').addEventListener('click', analyzeDocumentWithGemini);
    document.getElementById('btn-cancel-analyze').addEventListener('click', cancelAnalysis);
    document.getElementById('btn-retry-analyze').addEventListener('click', analyzeDocumentWithGemini);
    document.getElementById('btn-dismiss-analyze-error').addEventListener('click', hideAnalyzeError);
    document.getElementById('btn-error-open-key').addEventListener('click', () => {
      setApiDrawerOpen(true);
      scrollToCard('api-settings-drawer');
    });

    // Step 1: CSV / Paste Excel
    const csvFileInput = document.getElementById('csv-file-input');
    document.getElementById('btn-pick-csv').addEventListener('click', () => csvFileInput.click());
    csvFileInput.addEventListener('change', e => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = ev => {
        document.getElementById('csv-paste-input').value = ev.target.result || '';
        showToast(`Berkas ${file.name} berhasil dibaca. Klik "Muat Tabel" untuk memproses.`, 'info');
      };
      reader.onerror = () => showToast('Gagal membaca berkas CSV.', 'error');
      reader.readAsText(file);
    });
    document.getElementById('btn-fill-sample-csv').addEventListener('click', () => {
      document.getElementById('csv-paste-input').value = SAMPLE_CSV_WITH_MULTIVALUE;
      showToast('Contoh CSV dengan sel multi-nilai telah diisi.', 'info');
    });
    document.getElementById('btn-parse-csv').addEventListener('click', handleParseCsvInput);

    // Step 1: Manual Table Builder
    document.getElementById('btn-create-manual-table').addEventListener('click', handleCreateManualTable);

    // Step 2: Table & FD controls
    document.getElementById('btn-atomize-raw').addEventListener('click', handleAtomizeTable);
    document.getElementById('btn-add-row').addEventListener('click', addRawRow);
    document.getElementById('btn-add-col').addEventListener('click', toggleAddColForm);
    document.getElementById('add-col-inline-form').addEventListener('submit', submitNewColumn);
    document.getElementById('btn-cancel-add-col').addEventListener('click', () => {
      setAddColFormOpen(false);
      document.getElementById('btn-add-col').focus();
    });
    document.getElementById('btn-auto-detect-fd').addEventListener('click', runLocalFdDiscovery);
    document.getElementById('btn-add-fd').addEventListener('click', addFDManual);
    document.getElementById('btn-parse-narrative').addEventListener('click', parseNarrativeToFDs);
    document.getElementById('btn-process-unf').addEventListener('click', processUNFAnd1NF);

    // Step 3 -> Step 4 & 5
    document.getElementById('btn-process-2nf-3nf').addEventListener('click', process2NFAnd3NF);

    // Step 4 controls
    document.getElementById('key-display-mode-select').addEventListener('change', e => {
      globalState.keyDisplayMode = e.target.value;
      rerenderNormalizedCards();
      persistSession();
    });
    document.getElementById('btn-jump-erd').addEventListener('click', () => {
      switchStep(5);
      scrollToCard('card-step-5');
    });
    document.getElementById('btn-process-export').addEventListener('click', generateSQLExport);

    // Step 5 (ERD) controls
    document.getElementById('erd-direction-select').addEventListener('change', () => renderERDSection());
    document.getElementById('erd-stage-select').addEventListener('change', () => renderERDSection());
    document.getElementById('btn-download-erd-svg').addEventListener('click', downloadErdSvg);
    document.getElementById('btn-download-erd-png').addEventListener('click', downloadErdPng);
    document.getElementById('btn-copy-mermaid').addEventListener('click', () => {
      copyText(currentMermaidCode, 'Kode Mermaid ERD disalin ke clipboard.');
    });

    // Step 6 (SQL & Export) controls
    document.getElementById('sql-dialect-select').addEventListener('change', e => {
      globalState.sqlDialect = e.target.value;
      refreshExportOutputs();
      persistSession();
    });
    document.getElementById('export-stage-select').addEventListener('change', e => {
      globalState.useBcnfForExport = e.target.value === 'bcnf';
      refreshExportOutputs();
      persistSession();
    });
    document.getElementById('chk-include-inserts').addEventListener('change', e => {
      globalState.includeInsertSql = e.target.checked;
      refreshExportOutputs();
      persistSession();
    });

    document.getElementById('btn-copy-sql').addEventListener('click', () => {
      copyText(document.getElementById('sql-output').innerText, 'Kueri SQL berhasil disalin ke clipboard.');
    });
    document.getElementById('btn-download-sql').addEventListener('click', () => {
      downloadFile(document.getElementById('sql-output').innerText, `schema_normalisasi_${globalState.sqlDialect}.sql`, 'text/sql');
    });
    document.getElementById('btn-download-dbml').addEventListener('click', () => {
      downloadFile(currentDbmlCode, 'schema_normalisasi.dbml', 'text/plain');
    });
    document.getElementById('btn-download-md').addEventListener('click', downloadMarkdownReport);
    document.getElementById('btn-print-pdf').addEventListener('click', () => window.print());
    document.getElementById('btn-export-json').addEventListener('click', exportSchemaJSON);
  }

  /* =========================================================
     UTILITY & FEEDBACK HELPERS
     ========================================================= */
  function escapeHTML(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(message, type = 'info') {
    const region = document.getElementById('toast-region');
    const toast = document.createElement('div');
    const icons = { success: 'circle-check', error: 'circle-exclamation', info: 'circle-info' };
    toast.className = `toast toast-${type}`;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    toast.innerHTML = `<i class="fa-solid fa-${icons[type] || icons.info}" aria-hidden="true"></i><span></span>`;
    toast.querySelector('span').textContent = message;
    region.appendChild(toast);
    window.setTimeout(() => toast.remove(), 5000);
  }

  async function copyText(text, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(successMsg, 'success');
    } catch {
      showToast('Gagal menyalin teks. Periksa izin clipboard browser Anda.', 'error');
    }
  }

  function downloadFile(content, filename, mimeType = 'text/plain') {
    const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function scrollToCard(id) {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function switchStep(stepNum) {
    globalState.currentStep = stepNum;
    if (stepNum > globalState.maxStepReached) {
      globalState.maxStepReached = stepNum;
    }
    updateStepperUI();
  }

  function updateStepperUI() {
    document.querySelectorAll('.step-btn[data-step]').forEach(el => {
      const s = Number(el.dataset.step);
      const isActive = s === globalState.currentStep;
      el.classList.toggle('active', isActive);
      el.classList.toggle('completed', s < globalState.currentStep && s <= globalState.maxStepReached);
      if (isActive) {
        el.setAttribute('aria-current', 'step');
      } else {
        el.removeAttribute('aria-current');
      }
    });
  }

  function updateKeyBadge(active, message) {
    const badge = document.getElementById('key-status');
    badge.classList.remove('hidden');
    badge.className = active ? 'badge badge-status' : 'badge badge-fk';
    badge.innerText = message;
    updateHeaderApiIndicator(active);
  }

  function setKeyTestStatus(state, message) {
    const badge = document.getElementById('key-status');
    const detail = document.getElementById('key-test-detail');
    badge.classList.remove('hidden');
    badge.className = `badge ${state === 'checking' ? 'badge-checking' : state === 'success' ? 'badge-status' : 'badge-danger'}`;
    badge.innerHTML =
      state === 'checking'
        ? '<span class="status-spinner" aria-hidden="true"></span> Memeriksa API key...'
        : escapeHTML(message);
    detail.textContent =
      state === 'checking' ? 'Menghubungi Gemini API, mohon tunggu.' : '';
  }

  async function testApiKey() {
    const key = document.getElementById('api-key-input').value.trim();
    if (!key) {
      showToast('Masukkan Gemini API Key sebelum menguji koneksi.', 'error');
      document.getElementById('api-key-input').focus();
      return;
    }
    const button = document.getElementById('btn-test-key');
    const originalContent = button.innerHTML;
    button.disabled = true;
    button.innerHTML = '<span class="status-spinner" aria-hidden="true"></span> Menguji...';
    globalState.apiKey = '';
    setKeyTestStatus('checking');

    try {
      await Gemini.testApiKeyConnection(key);
      globalState.apiKey = key;
      setKeyTestStatus('success', 'Koneksi berhasil');
      updateHeaderApiIndicator(true);
      showToast('API key valid dan terhubung ke Gemini.', 'success');
      try {
        localStorage.setItem('gemini_api_key', key);
      } catch {
        showToast('Koneksi berhasil, tetapi API key tidak dapat disimpan di browser ini.', 'error');
      }
      refreshAvailableModels({ force: true, silent: true });
    } catch (err) {
      setKeyTestStatus('error', 'Koneksi gagal');
      updateHeaderApiIndicator(false);
      showToast(`Gagal menguji API key: ${err.message}`, 'error');
    } finally {
      button.disabled = false;
      button.innerHTML = originalContent;
    }
  }

  async function refreshAvailableModels({ force = false, silent = false } = {}) {
    const key = document.getElementById('api-key-input').value.trim() || globalState.apiKey;
    if (!key) {
      if (!silent) {
        showToast('Masukkan Gemini API Key terlebih dahulu untuk memuat daftar model akun Anda.', 'error');
        document.getElementById('api-key-input').focus();
      }
      return;
    }

    const btn = document.getElementById('btn-refresh-models');
    const origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="status-spinner" aria-hidden="true"></span> Memuat...';

    try {
      const models = await Gemini.listAvailableModels(key, null, force);
      modelListLoadedForKey = key;
      const group = document.getElementById('gemini-discovered-models-group');
      const select = document.getElementById('gemini-model-select');
      const currentVal = globalState.geminiModelPref || select.value || 'auto-fast';

      group.innerHTML = '';
      if (models.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.disabled = true;
        opt.textContent = 'Tidak ada model Gemini generateContent ditemukan';
        group.appendChild(opt);
      } else {
        models.forEach(m => {
          const opt = document.createElement('option');
          opt.value = m.id;
          const famTag = m.family === 'pro' ? 'Pro' : m.family === 'flash' ? 'Flash' : 'Gemini';
          opt.textContent = `${m.id} (${famTag})`;
          group.appendChild(opt);
        });
      }

      ensureOptionSelected(select, currentVal);
      updateModelSelectionNote();
      if (!silent) {
        showToast(`Berhasil memuat ${models.length} model Gemini aktif dari akun Anda.`, 'success');
      }
    } catch (err) {
      if (!silent) {
        showToast(`Gagal memuat daftar model: ${err.message}`, 'error');
      }
    } finally {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }

  /* =========================================================
     SESSION SAVE / LOAD / RESET
     ========================================================= */
  function downloadProjectFile() {
    if (!globalState.columns.length) {
      showToast('Belum ada data proyek untuk disimpan.', 'error');
      return;
    }
    downloadFile(State.serializeProject(globalState), 'proyek_normalisasi.json', 'application/json');
    showToast('File proyek (.json) berhasil diunduh.', 'success');
  }

  function handleProjectFileImport(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      try {
        const loaded = State.deserializeProject(ev.target.result);
        applyLoadedProject(loaded, `Proyek "${file.name}" berhasil dimuat.`);
      } catch (err) {
        showToast(`Gagal memuat proyek: ${err.message}`, 'error');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  function applyLoadedProject(loaded, message) {
    globalState.columns = [...loaded.columns];
    globalState.rawData = loaded.rawData.map(r => [...r]);
    globalState.fds = JSON.parse(JSON.stringify(loaded.fds));
    globalState.primaryKeys = [...loaded.primaryKeys];
    globalState.suggestedTables3NF = JSON.parse(JSON.stringify(loaded.suggestedTables3NF || []));
    globalState.isSimulatedData = Boolean(loaded.isSimulatedData);
    globalState.keyDisplayMode = loaded.keyDisplayMode || 'academic';
    globalState.sqlDialect = loaded.sqlDialect || 'mysql';
    globalState.includeInsertSql = loaded.includeInsertSql !== false;
    globalState.useBcnfForExport = Boolean(loaded.useBcnfForExport);

    document.getElementById('key-display-mode-select').value = globalState.keyDisplayMode;
    document.getElementById('sql-dialect-select').value = globalState.sqlDialect;
    document.getElementById('chk-include-inserts').checked = globalState.includeInsertSql;

    hideDownstreamCards();
    renderRawDataTableAndFDs('Proyek Tersimpan');
    switchStep(2);
    scrollToCard('card-step-2');
    persistSession();
    showToast(message, 'success');
  }

  async function handleResetSession() {
    if (globalState.columns.length > 0) {
      const ok = await openConfirmModal({
        title: 'Reset Sesi Proyek',
        message: 'Bersihkan seluruh data tabel, Functional Dependencies, dan hasil normalisasi saat ini?',
        confirmLabel: 'Ya, Reset Sesi',
        cancelLabel: 'Batal',
        danger: true
      });
      if (!ok) return;
    }
    const keptKey = globalState.apiKey;
    globalState = State.createInitialState();
    globalState.apiKey = keptKey;
    State.clearSessionStorage();

    document.getElementById('card-step-2').classList.add('hidden');
    hideDownstreamCards();
    document.getElementById('preview-container').classList.add('hidden');
    document.getElementById('csv-paste-input').value = '';
    document.getElementById('manual-columns-input').value = '';
    document.getElementById('restore-session-banner').classList.add('hidden');

    globalState.maxStepReached = 1;
    switchStep(1);
    scrollToCard('card-step-1');
    showToast('Sesi telah dibersihkan. Silakan pilih sumber data baru.', 'info');
  }

  function hideDownstreamCards() {
    document.getElementById('card-step-3').classList.add('hidden');
    document.getElementById('card-step-4').classList.add('hidden');
    document.getElementById('card-step-5').classList.add('hidden');
    document.getElementById('card-step-6').classList.add('hidden');
    globalState.tables2NF = [];
    globalState.tables3NF = [];
    globalState.tablesBCNF = [];
    globalState.normResult = null;
  }

  /* =========================================================
     STEP 01: DEMO, CSV/PASTE, MANUAL & AI UPLOAD
     ========================================================= */
  function loadDemoData(mockData, label) {
    globalState.columns = [...mockData.columns];
    globalState.rawData = mockData.data.map(row => [...row]);
    globalState.fds = JSON.parse(JSON.stringify(mockData.fds));
    globalState.primaryKeys = [...(mockData.primaryKeys || [])];
    globalState.suggestedTables3NF = mockData.suggestedTables3NF
      ? JSON.parse(JSON.stringify(mockData.suggestedTables3NF))
      : [];
    globalState.isSimulatedData = false;

    hideDownstreamCards();
    renderRawDataTableAndFDs(`Demo: ${label}`);
    switchStep(2);
    scrollToCard('card-step-2');
    persistSession();
    showToast(`Data demo "${label}" dimuat. Periksa tabel dan FD sebelum melanjutkan.`, 'success');
  }

  function handleParseCsvInput() {
    const rawText = document.getElementById('csv-paste-input').value;
    try {
      const { columns, data } = DataIO.parseDelimitedText(rawText);
      globalState.columns = columns;
      globalState.rawData = data;
      globalState.isSimulatedData = false;
      globalState.suggestedTables3NF = [];

      const nonAtomic = DataIO.detectNonAtomicCells(columns, data);
      const discovery = DataIO.discoverFunctionalDependencies(columns, data);
      globalState.fds = discovery.fds;
      globalState.primaryKeys = discovery.suggestedPK;

      hideDownstreamCards();
      renderRawDataTableAndFDs('Deteksi FD Lokal');
      switchStep(2);
      scrollToCard('card-step-2');
      persistSession();

      if (nonAtomic.length > 0) {
        showToast(
          `Tabel dimuat (${columns.length} kolom, ${data.length} baris). Terdeteksi ${nonAtomic.length} sel multi-nilai yang melanggar 1NF.`,
          'info'
        );
      } else {
        showToast(`CSV dimuat (${columns.length} kolom, ${data.length} baris). ${discovery.confidenceNote}`, 'success');
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function handleCreateManualTable() {
    const colStr = document.getElementById('manual-columns-input').value.trim();
    const rowCount = Math.max(1, Math.min(20, parseInt(document.getElementById('manual-rows-count').value, 10) || 3));

    const cols = colStr
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);

    if (cols.length < 2) {
      showToast('Masukkan minimal 2 nama kolom yang dipisahkan dengan koma.', 'error');
      return;
    }

    const uniqueCols = [];
    const seen = new Set();
    cols.forEach(c => {
      if (!seen.has(c.toLowerCase())) {
        seen.add(c.toLowerCase());
        uniqueCols.push(c);
      }
    });

    globalState.columns = uniqueCols;
    globalState.rawData = Array.from({ length: rowCount }, () => uniqueCols.map(() => ''));
    globalState.fds = [];
    globalState.primaryKeys = [uniqueCols[0]];
    globalState.suggestedTables3NF = [];
    globalState.isSimulatedData = false;

    hideDownstreamCards();
    renderRawDataTableAndFDs('Tabel Manual');
    switchStep(2);
    scrollToCard('card-step-2');
    persistSession();
    showToast(`Tabel manual (${uniqueCols.length} kolom, ${rowCount} baris) siap diisi.`, 'success');
  }

  function handleFileUpload(file) {
    if (!file) return;
    hideAnalyzeError();

    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
    if (!allowedTypes.includes(file.type)) {
      showToast('Format tidak didukung. Pilih berkas JPG, PNG, WEBP, atau PDF.', 'error');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      showToast('Ukuran file terlalu besar (maks. 15 MB).', 'error');
      return;
    }

    const reader = new FileReader();
    reader.onload = async e => {
      const dataUrl = e.target.result;
      const opt = await Gemini.optimizeImageDataUrl(dataUrl, file.type, file.size);

      globalState.fileB64 = opt.base64;
      globalState.fileMimeType = opt.mimeType;
      globalState.fileName = file.name;
      globalState.fileSize = opt.optimizedBytes;
      updateEstimateNote();

      const previewContainer = document.getElementById('preview-container');
      const imgPreview = document.getElementById('image-preview');
      const fileIcon = document.getElementById('file-icon');
      const optNote = document.getElementById('file-opt-note');

      document.getElementById('file-name').textContent = file.name;
      document.getElementById('file-size').textContent = opt.wasOptimized
        ? `${(opt.optimizedBytes / 1024).toFixed(1)} KB (dioptimasi dari ${(file.size / 1024).toFixed(1)} KB)`
        : `${(file.size / 1024).toFixed(1)} KB`;

      if (opt.wasOptimized) {
        optNote.className = 'notice-bar notice-info';
        optNote.innerHTML = `<div class="notice-body"><i class="fa-solid fa-compress" aria-hidden="true"></i><span>Gambar dikompresi otomatis dari <strong>${(file.size / 1024).toFixed(0)} KB</strong> menjadi <strong>${(opt.optimizedBytes / 1024).toFixed(0)} KB</strong> (${opt.width}x${opt.height}px) agar unggahan ke Gemini cepat dan bebas timeout.</span></div>`;
      } else if (file.type === 'application/pdf' && file.size > 4 * 1024 * 1024) {
        optNote.className = 'notice-bar notice-warning';
        optNote.innerHTML = `<div class="notice-body"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i><span>PDF berukuran cukup besar (${(file.size / (1024 * 1024)).toFixed(1)} MB). Jika analisis melambat, disarankan mengunggah 1 sampai 3 halaman yang berisi tabel saja.</span></div>`;
      } else {
        optNote.classList.add('hidden');
      }

      if (file.type === 'application/pdf') {
        imgPreview.classList.add('hidden');
        fileIcon.className = 'fa-solid fa-file-pdf';
        fileIcon.style.color = '#DC2626';
      } else {
        imgPreview.src = dataUrl;
        imgPreview.classList.remove('hidden');
        fileIcon.className = 'fa-solid fa-file-image';
        fileIcon.style.color = '#1D4ED8';
      }

      previewContainer.classList.remove('hidden');
      showToast(`${file.name} siap diekstrak dengan Gemini AI.`, 'success');
    };
    reader.onerror = () => showToast('Gagal membaca file.', 'error');
    reader.readAsDataURL(file);
  }

  function hideAnalyzeError() {
    document.getElementById('analyze-error-panel').classList.add('hidden');
  }

  function showAnalyzeError(errObj) {
    const panel = document.getElementById('analyze-error-panel');
    const titleEl = document.getElementById('analyze-error-title');
    const msgEl = document.getElementById('analyze-error-message');
    const sugEl = document.getElementById('analyze-error-suggestion');
    const retryBtn = document.getElementById('btn-retry-analyze');
    const keyBtn = document.getElementById('btn-error-open-key');
    const techWrap = document.getElementById('analyze-error-tech-wrap');
    const techEl = document.getElementById('analyze-error-details');

    titleEl.textContent = errObj.title || 'Analisis Dokumen Gagal';
    msgEl.textContent = errObj.message || 'Terjadi kendala saat memproses dokumen.';
    sugEl.innerHTML = `<strong>Saran perbaikan:</strong> ${escapeHTML(errObj.suggestion || 'Coba ulangi permintaan.')}`;

    retryBtn.classList.toggle('hidden', errObj.canRetry === false);
    keyBtn.classList.toggle('hidden', !errObj.openApiKey);

    const lines = [];
    if (errObj.code) lines.push(`Kode Error : ${errObj.code}`);
    if (globalState.fileName) {
      lines.push(`Berkas     : ${globalState.fileName} (${Math.round(globalState.fileSize / 1024)} KB, ${globalState.fileMimeType})`);
    }
    if (Array.isArray(errObj.attempts) && errObj.attempts.length > 0) {
      lines.push('Riwayat Percobaan Model:');
      errObj.attempts.forEach((a, idx) => {
        lines.push(`  ${idx + 1}. ${a.model} -> status ${a.status} (${a.durationSec} dtk): ${a.detail}`);
      });
    }
    if (errObj.technicalDetails) {
      lines.push(`Detail API : ${errObj.technicalDetails}`);
    }

    if (lines.length > 0) {
      techEl.textContent = lines.join('\n');
      techWrap.classList.remove('hidden');
    } else {
      techWrap.classList.add('hidden');
    }

    panel.classList.remove('hidden');
  }

  function estimateAnalysisSeconds(sizeBytes = 0, mime = '') {
    const sizeKB = sizeBytes / 1024;
    let seconds = 8 + (sizeKB / 100) * 1.5;
    if (mime === 'application/pdf') seconds += 6;
    return Math.round(Math.min(Math.max(seconds, 8), 60));
  }

  function formatSeconds(sec) {
    sec = Math.max(0, Math.round(sec));
    if (sec < 60) return `${sec} detik`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return s ? `${m} menit ${s} detik` : `${m} menit`;
  }

  function updateEstimateNote() {
    const note = document.getElementById('estimate-text');
    if (!note || !globalState.fileB64) return;
    const est = estimateAnalysisSeconds(globalState.fileSize, globalState.fileMimeType);
    note.textContent = `${Math.max(5, Math.round(est * 0.7))} sampai ${Math.round(est * 1.4)} detik`;
  }

  function startLoadingUI(estimateSec) {
    const panel = document.getElementById('analyze-loading');
    const stage = document.getElementById('loading-stage');
    const bar = document.getElementById('loading-progress');
    const elapsedEl = document.getElementById('loading-elapsed');
    const remainingEl = document.getElementById('loading-remaining');
    const cancelBtn = document.getElementById('btn-cancel-analyze');

    panel.classList.remove('hidden');
    cancelBtn.classList.remove('hidden');
    bar.style.width = '0%';
    const startedAt = Date.now();

    const tick = () => {
      const elapsed = (Date.now() - startedAt) / 1000;
      const ratio = elapsed / estimateSec;
      const pct = ratio < 1 ? ratio * 85 : 85 + (1 - Math.exp(-(ratio - 1))) * 10;
      bar.style.width = `${Math.min(pct, 95).toFixed(1)}%`;
      elapsedEl.textContent = formatSeconds(elapsed);
      remainingEl.textContent = ratio < 1 ? `sekitar ${formatSeconds(estimateSec - elapsed)}` : 'sebentar lagi...';

      if (ratio < 0.15) stage.textContent = 'Mengirim dokumen ke Gemini...';
      else if (ratio < 0.5) stage.textContent = 'Membaca struktur isi dokumen...';
      else if (ratio < 0.85) stage.textContent = 'Menyusun kolom, data, dan Functional Dependencies...';
      else stage.textContent = 'Menyelesaikan hasil ekstraksi...';
    };

    tick();
    clearInterval(loadingTimer);
    loadingTimer = setInterval(tick, 500);
  }

  function stopLoadingUI() {
    clearInterval(loadingTimer);
    loadingTimer = null;
    const bar = document.getElementById('loading-progress');
    if (bar) bar.style.width = '100%';
    document.getElementById('btn-cancel-analyze').classList.add('hidden');
    setTimeout(() => document.getElementById('analyze-loading').classList.add('hidden'), 300);
  }

  function cancelAnalysis() {
    if (analyzeController) analyzeController.abort();
  }

  async function analyzeDocumentWithGemini() {
    hideAnalyzeError();

    const activeKey = globalState.apiKey || localStorage.getItem('gemini_api_key');
    if (!activeKey) {
      showAnalyzeError({
        code: 'MISSING_API_KEY',
        title: 'Gemini API Key Belum Dipasang',
        message: 'Analisis gambar dan PDF membutuhkan Gemini API Key pribadi.',
        suggestion: 'Klik "Periksa API Key" untuk memasukkan kunci gratis dari Google AI Studio, atau gunakan tab Impor CSV / Manual tanpa API key.',
        canRetry: false,
        openApiKey: true
      });
      return;
    }
    globalState.apiKey = activeKey;
    if (!globalState.fileB64) {
      showToast('Pilih berkas dokumen terlebih dahulu.', 'error');
      return;
    }

    const btn = document.getElementById('btn-analyze');
    const originalBtnText = 'Ekstrak Struktur & FD dengan Gemini';
    btn.innerHTML = '<span class="status-spinner" aria-hidden="true"></span> Sedang Mengekstrak...';
    btn.disabled = true;

    const controller = new AbortController();
    analyzeController = controller;

    startLoadingUI(estimateAnalysisSeconds(globalState.fileSize, globalState.fileMimeType));

    try {
      const result = await Gemini.analyzeDocument(
        globalState.apiKey,
        globalState.fileMimeType,
        globalState.fileB64,
        {
          signal: controller.signal,
          modelPreference: globalState.geminiModelPref || 'auto-fast',
          onProgress: info => {
            const stageEl = document.getElementById('loading-stage');
            if (stageEl && info && info.stage) {
              stageEl.textContent = `${info.stage} (percobaan ${info.attemptIndex}/${info.totalCandidates})`;
            }
          }
        }
      );

      globalState.columns = result.columns;
      globalState.rawData = result.data;
      globalState.fds = result.fds;
      globalState.primaryKeys = result.primaryKeys;
      globalState.suggestedTables3NF = result.suggestedTables3NF;
      globalState.isSimulatedData = result.isSimulatedData;

      hideDownstreamCards();
      renderRawDataTableAndFDs(`Hasil Gemini (${result.usedModel || 'AI'})`);
      switchStep(2);
      scrollToCard('card-step-2');
      persistSession();

      showToast(
        globalState.isSimulatedData
          ? `Ekstraksi selesai via ${result.usedModel}. Data simulasi dibuat otomatis dari skema dokumen.`
          : `Data dokumen berhasil diekstrak via ${result.usedModel}.`,
        'success'
      );
    } catch (err) {
      const structured = Gemini.classifyRuntimeError(err, {
        mimeType: globalState.fileMimeType,
        payloadBytes: globalState.fileSize
      });
      if (structured.code === 'USER_CANCELLED') {
        showToast('Analisis dibatalkan.', 'info');
      } else {
        showAnalyzeError(structured);
        showToast(`${structured.title}: ${structured.message}`, 'error');
      }
    } finally {
      analyzeController = null;
      stopLoadingUI();
      btn.textContent = originalBtnText;
      btn.disabled = false;
    }
  }

  /* =========================================================
     STEP 02: EDITABLE RAW TABLE, ATOMIZATION & FDs
     ========================================================= */
  function renderRawDataTableAndFDs(sourceLabel) {
    document.getElementById('card-step-2').classList.remove('hidden');

    if (sourceLabel) {
      document.getElementById('fd-source-badge').textContent = sourceLabel;
    }

    document.getElementById('simulation-notice').classList.toggle('hidden', !globalState.isSimulatedData);

    const nonAtomicFindings = DataIO.detectNonAtomicCells(globalState.columns, globalState.rawData);
    const nonAtomicSet = new Set(nonAtomicFindings.map(f => `${f.rowIndex}:${f.colIndex}`));
    const nonAtomicNotice = document.getElementById('non-atomic-notice');
    if (nonAtomicFindings.length > 0) {
      nonAtomicNotice.classList.remove('hidden');
      const sample = nonAtomicFindings[0];
      document.getElementById('non-atomic-detail').textContent =
        `Ditemukan ${nonAtomicFindings.length} sel berisi lebih dari satu nilai (contoh: kolom "${sample.column}" bernilai "${sample.value}"). Klik tombol di samping untuk memecahnya menjadi baris atomik 1NF.`;
    } else {
      nonAtomicNotice.classList.add('hidden');
    }

    const table = document.getElementById('raw-data-table');
    table.querySelector('thead').innerHTML = `
      <tr>
        <th class="th-action-col no-print" title="Hapus baris">#</th>
        ${globalState.columns
          .map(
            (c, i) => `
          <th>
            <div class="col-header-wrap">
              <span contenteditable="true" class="editable-col-header" data-col-index="${i}" title="Klik untuk mengubah nama kolom">${escapeHTML(c)}</span>
              <button type="button" class="btn-delete-col no-print" data-delete-col-index="${i}" title="Hapus kolom '${escapeHTML(c)}'" aria-label="Hapus kolom ${escapeHTML(c)}">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
              </button>
            </div>
          </th>
        `
          )
          .join('')}
      </tr>
    `;

    table.querySelector('tbody').innerHTML = globalState.rawData
      .map(
        (row, rIdx) => `
        <tr>
          <td class="td-action-col no-print">
            <button type="button" class="btn-delete-row" data-delete-row-index="${rIdx}" title="Hapus baris ${rIdx + 1}" aria-label="Hapus baris ${rIdx + 1}">
              <i class="fa-solid fa-xmark" aria-hidden="true"></i>
            </button>
          </td>
          ${row
            .map((cell, cIdx) => {
              const isNonAtomic = nonAtomicSet.has(`${rIdx}:${cIdx}`);
              return `<td contenteditable="true" class="${isNonAtomic ? 'cell-non-atomic' : ''}" data-row="${rIdx}" data-col="${cIdx}" title="${isNonAtomic ? 'Sel multi-nilai (melanggar 1NF)' : 'Klik untuk menyunting nilai'}">${escapeHTML(cell)}</td>`;
            })
            .join('')}
        </tr>
      `
      )
      .join('');

    table.querySelectorAll('.btn-delete-col').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        deleteColumn(parseInt(btn.dataset.deleteColIndex, 10));
      });
    });

    table.querySelectorAll('.btn-delete-row').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        deleteRow(parseInt(btn.dataset.deleteRowIndex, 10));
      });
    });

    table.querySelectorAll('.editable-col-header').forEach(headerEl => {
      headerEl.addEventListener('blur', e => {
        const colIndex = parseInt(e.target.dataset.colIndex, 10);
        const newName = e.target.innerText.trim();
        const oldName = globalState.columns[colIndex];
        if (!newName) {
          e.target.innerText = oldName;
          return;
        }
        if (newName !== oldName) {
          renameColumn(oldName, newName, colIndex, e.target);
        }
      });
      headerEl.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.target.blur();
        }
      });
    });

    table.querySelectorAll('tbody td[contenteditable="true"]').forEach(td => {
      td.addEventListener('blur', e => {
        const r = parseInt(e.target.dataset.row, 10);
        const c = parseInt(e.target.dataset.col, 10);
        if (globalState.rawData[r]) {
          globalState.rawData[r][c] = DataIO.coerceCellValue(e.target.innerText.trim());
          persistSession();
          const findings = DataIO.detectNonAtomicCells(globalState.columns, globalState.rawData);
          const isStillNonAtomic = findings.some(f => f.rowIndex === r && f.colIndex === c);
          e.target.classList.toggle('cell-non-atomic', isStillNonAtomic);
          document.getElementById('non-atomic-notice').classList.toggle('hidden', findings.length === 0);
        }
      });
    });

    renderFDList();
  }

  function handleAtomizeTable() {
    const res = DataIO.atomizeTable(globalState.columns, globalState.rawData);
    if (res.atomizedCellsCount === 0) {
      showToast('Seluruh sel sudah bersifat atomik (memenuhi 1NF).', 'info');
      return;
    }
    globalState.rawData = res.rows;
    if (globalState.fds.length === 0) {
      const disc = DataIO.discoverFunctionalDependencies(globalState.columns, globalState.rawData);
      globalState.fds = disc.fds;
      globalState.primaryKeys = disc.suggestedPK;
    }
    renderRawDataTableAndFDs();
    refreshIfOpen1NF();
    persistSession();
    showToast(
      `Atomisasi 1NF selesai: ${res.atomizedCellsCount} sel majemuk dipecah (${res.originalRowCount} menjadi ${res.expandedRowCount} baris).`,
      'success'
    );
  }

  function addRawRow() {
    if (!globalState.columns.length) return;
    globalState.rawData.push(globalState.columns.map(() => ''));
    renderRawDataTableAndFDs();
    refreshIfOpen1NF();
    persistSession();
  }

  function deleteRow(rowIndex) {
    if (globalState.rawData.length <= 1) {
      showToast('Tabel harus memiliki minimal 1 baris data.', 'error');
      return;
    }
    globalState.rawData.splice(rowIndex, 1);
    renderRawDataTableAndFDs();
    refreshIfOpen1NF();
    persistSession();
  }

  function toggleAddColForm() {
    const isHidden = document.getElementById('add-col-inline-form').classList.contains('hidden');
    setAddColFormOpen(isHidden);
  }

  function submitNewColumn(e) {
    e.preventDefault();
    const input = document.getElementById('new-col-name-input');
    const clean = input.value.trim();
    if (!clean) {
      showToast('Masukkan nama kolom baru terlebih dahulu.', 'error');
      input.focus();
      return;
    }
    if (globalState.columns.some(c => c.toLowerCase() === clean.toLowerCase())) {
      showToast(`Kolom "${clean}" sudah ada di tabel.`, 'error');
      input.focus();
      return;
    }
    globalState.columns.push(clean);
    globalState.rawData.forEach(row => row.push(''));
    setAddColFormOpen(false);
    renderRawDataTableAndFDs();
    refreshIfOpen1NF();
    persistSession();
    showToast(`Kolom "${clean}" ditambahkan.`, 'success');
  }

  async function deleteColumn(colIndex) {
    if (colIndex < 0 || colIndex >= globalState.columns.length) return;
    if (globalState.columns.length <= 1) {
      showToast('Tabel harus memiliki minimal 1 kolom.', 'error');
      return;
    }
    const deletedCol = globalState.columns[colIndex];
    const ok = await openConfirmModal({
      title: 'Hapus Kolom Tabel',
      message: `Hapus kolom "${deletedCol}" beserta seluruh nilainya dari tabel data mentah?`,
      confirmLabel: 'Hapus Kolom',
      cancelLabel: 'Batal',
      danger: true
    });
    if (!ok) return;

    globalState.columns.splice(colIndex, 1);
    globalState.rawData.forEach(row => {
      if (Array.isArray(row) && row.length > colIndex) row.splice(colIndex, 1);
    });
    globalState.primaryKeys = globalState.primaryKeys.filter(k => k !== deletedCol);
    globalState.fds = globalState.fds
      .map(fd => ({
        lhs: fd.lhs.filter(k => k !== deletedCol),
        rhs: fd.rhs.filter(k => k !== deletedCol)
      }))
      .filter(fd => fd.lhs.length > 0 && fd.rhs.length > 0);

    if (Array.isArray(globalState.suggestedTables3NF)) {
      globalState.suggestedTables3NF.forEach(t => {
        if (Array.isArray(t.columns)) t.columns = t.columns.filter(c => c !== deletedCol);
        if (Array.isArray(t.primaryKeys)) t.primaryKeys = t.primaryKeys.filter(k => k !== deletedCol);
        if (Array.isArray(t.foreignKeys)) t.foreignKeys = t.foreignKeys.filter(k => k !== deletedCol);
      });
      globalState.suggestedTables3NF = globalState.suggestedTables3NF.filter(t => t.columns && t.columns.length > 0);
    }

    renderRawDataTableAndFDs();
    refreshIfOpen1NF();
    persistSession();
    showToast(`Kolom "${deletedCol}" dihapus.`, 'success');
  }

  function renameColumn(oldName, newName, colIndex, headerEl) {
    const duplicate = globalState.columns.some((c, idx) => idx !== colIndex && c.toLowerCase() === newName.toLowerCase());
    if (duplicate) {
      showToast(`Nama kolom "${newName}" sudah digunakan kolom lain.`, 'error');
      if (headerEl) headerEl.innerText = oldName;
      return;
    }

    globalState.columns[colIndex] = newName;
    globalState.primaryKeys = globalState.primaryKeys.map(k => (k === oldName ? newName : k));
    globalState.fds.forEach(fd => {
      fd.lhs = fd.lhs.map(k => (k === oldName ? newName : k));
      fd.rhs = fd.rhs.map(k => (k === oldName ? newName : k));
    });
    if (Array.isArray(globalState.suggestedTables3NF)) {
      globalState.suggestedTables3NF.forEach(t => {
        if (Array.isArray(t.columns)) t.columns = t.columns.map(c => (c === oldName ? newName : c));
        if (Array.isArray(t.primaryKeys)) t.primaryKeys = t.primaryKeys.map(k => (k === oldName ? newName : k));
        if (Array.isArray(t.foreignKeys)) t.foreignKeys = t.foreignKeys.map(k => (k === oldName ? newName : k));
      });
    }

    renderFDList();
    refreshIfOpen1NF();
    persistSession();
    showToast(`Kolom "${oldName}" diperbarui menjadi "${newName}".`, 'info');
  }

  function runLocalFdDiscovery() {
    const discovery = DataIO.discoverFunctionalDependencies(globalState.columns, globalState.rawData);
    globalState.fds = discovery.fds;
    if (discovery.suggestedPK.length > 0) {
      globalState.primaryKeys = discovery.suggestedPK;
    }
    renderFDList();
    document.getElementById('fd-source-badge').textContent = 'Deteksi Lokal';
    refreshIfOpen1NF();
    persistSession();
    showToast(discovery.confidenceNote, 'info');
  }

  function renderFDList() {
    const container = document.getElementById('fd-list-container');
    if (globalState.fds.length === 0) {
      container.innerHTML = `<p class="muted-text">Belum ada Functional Dependencies. Tambahkan manual di samping atau klik "Deteksi FD Lokal".</p>`;
      return;
    }

    container.innerHTML = globalState.fds
      .map(
        (fd, idx) => `
      <div class="fd-item">
        <span class="fd-formula">${escapeHTML(fd.lhs.join(', '))} &rarr; ${escapeHTML(fd.rhs.join(', '))}</span>
        <button type="button" data-remove-fd="${idx}" class="btn btn-subtle btn-compact no-print" aria-label="Hapus FD ${escapeHTML(fd.lhs.join(', '))} ke ${escapeHTML(fd.rhs.join(', '))}">
          <i class="fa-solid fa-trash" aria-hidden="true"></i> Hapus
        </button>
      </div>
    `
      )
      .join('');

    container.querySelectorAll('button[data-remove-fd]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.removeFd, 10);
        globalState.fds.splice(idx, 1);
        renderFDList();
        refreshIfOpen1NF();
        persistSession();
      });
    });
  }

  function addFDManual() {
    const lhsRaw = document.getElementById('fd-lhs').value.split(',').map(s => s.trim()).filter(Boolean);
    const rhsRaw = document.getElementById('fd-rhs').value.split(',').map(s => s.trim()).filter(Boolean);
    if (!lhsRaw.length || !rhsRaw.length) {
      showToast('Isi atribut penentu (X) dan atribut yang ditentukan (Y).', 'error');
      return;
    }

    const resolveCol = name => globalState.columns.find(c => c.toLowerCase() === name.toLowerCase()) || null;
    const lhs = lhsRaw.map(resolveCol);
    const rhs = rhsRaw.map(resolveCol);

    const invalid = [...lhsRaw.filter((_, i) => !lhs[i]), ...rhsRaw.filter((_, i) => !rhs[i])];
    if (invalid.length > 0) {
      showToast(`Kolom tidak ditemukan di tabel: ${invalid.join(', ')}.`, 'error');
      return;
    }

    globalState.fds.push({ lhs, rhs });
    globalState.fds = Engine.normalizeFDs(globalState.fds, globalState.columns);
    renderFDList();
    document.getElementById('fd-lhs').value = '';
    document.getElementById('fd-rhs').value = '';
    refreshIfOpen1NF();
    persistSession();
    showToast('Ketergantungan fungsional ditambahkan.', 'success');
  }

  async function parseNarrativeToFDs() {
    const narrative = document.getElementById('fd-narrative').value.trim();
    if (!narrative) return showToast('Masukkan narasi aturan bisnis terlebih dahulu.', 'error');
    globalState.apiKey = globalState.apiKey || localStorage.getItem('gemini_api_key') || '';
    if (!globalState.apiKey) {
      showToast('Gemini API Key diperlukan untuk menerjemahkan narasi AI.', 'error');
      setApiDrawerOpen(true);
      return;
    }

    const btn = document.getElementById('btn-parse-narrative');
    btn.innerHTML = '<span class="status-spinner" aria-hidden="true"></span> Menerjemahkan...';
    btn.disabled = true;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 60000);

    try {
      const extracted = await Gemini.parseNarrativeToFDs(globalState.apiKey, globalState.columns, narrative, {
        signal: controller.signal,
        modelPreference: globalState.geminiModelPref || 'auto-fast'
      });
      extracted.forEach(fd => globalState.fds.push(fd));
      globalState.fds = Engine.normalizeFDs(globalState.fds, globalState.columns);
      renderFDList();
      document.getElementById('fd-narrative').value = '';
      refreshIfOpen1NF();
      persistSession();
      showToast('Aturan bisnis diterjemahkan ke daftar FD.', 'success');
    } catch (err) {
      showToast(`Gagal menerjemahkan narasi: ${err.name === 'AbortError' ? 'Waktu habis.' : err.message}`, 'error');
    } finally {
      clearTimeout(timeoutId);
      btn.textContent = 'Terjemahkan ke FD';
      btn.disabled = false;
    }
  }

  function refreshIfOpen1NF() {
    const card = document.getElementById('card-step-3');
    if (card && !card.classList.contains('hidden')) {
      renderUNFSection();
      render1NFAndAnomalies();
    }
  }

  /* =========================================================
     STEP 03: UNF, 1NF, CANDIDATE KEYS & ANOMALIES
     ========================================================= */
  async function processUNFAnd1NF() {
    if (!globalState.columns.length || !globalState.rawData.length) {
      showToast('Belum ada data untuk dinormalisasi.', 'error');
      return;
    }

    const nonAtomic = DataIO.detectNonAtomicCells(globalState.columns, globalState.rawData);
    if (nonAtomic.length > 0) {
      const ok = await openConfirmModal({
        title: 'Sel Multi-Nilai Terdeteksi',
        message: `Ditemukan ${nonAtomic.length} sel multi-nilai yang melanggar 1NF. Atomisasi otomatis sekarang sebelum masuk ke tahap 1NF?`,
        confirmLabel: 'Atomisasi Otomatis',
        cancelLabel: 'Lanjutkan Tanpa Atomisasi'
      });
      if (ok) {
        const res = DataIO.atomizeTable(globalState.columns, globalState.rawData);
        globalState.rawData = res.rows;
        renderRawDataTableAndFDs();
      }
    }

    if (globalState.primaryKeys.length === 0) {
      const cks = Engine.findCandidateKeys(globalState.columns, globalState.fds);
      if (cks.length > 0) globalState.primaryKeys = [...cks[0]];
    }

    document.getElementById('card-step-3').classList.remove('hidden');
    renderUNFSection();
    render1NFAndAnomalies();

    switchStep(3);
    scrollToCard('card-step-3');
    persistSession();
    showToast('UNF, 1NF, validasi Candidate Key, dan analisis anomali siap ditinjau.', 'success');
  }

  function renderUNFSection() {
    const unf = DataIO.buildUnfGroupedView(globalState.columns, globalState.rawData, globalState.primaryKeys, globalState.fds);
    const container = document.getElementById('unf-display');

    const metaHtml = `
      <div class="unf-meta-bar">
        <span class="unf-pill"><strong>Total Atribut:</strong> ${globalState.columns.length}</span>
        <span class="unf-pill"><strong>Header (Tunggal):</strong> ${escapeHTML(unf.headerCols.join(', ') || '-')}</span>
        <span class="unf-pill"><strong>Repeating Group:</strong> ${escapeHTML(unf.repeatingCols.join(', ') || 'Tidak ada pengelompokan berulang')}</span>
      </div>
    `;

    if (!unf.hasRepeatingGroup) {
      container.innerHTML = `
        ${metaHtml}
        <div class="proof-panel">
          <strong>Himpunan Atribut Universal (UNF):</strong> ${escapeHTML(globalState.columns.join(', '))}
        </div>
      `;
      return;
    }

    container.innerHTML = `
      ${metaHtml}
      <div class="table-wrapper">
        <table>
          <thead>
            <tr>
              ${unf.headerCols.map(c => `<th>${escapeHTML(c)}</th>`).join('')}
              <th>Repeating Group (${escapeHTML(unf.repeatingCols.join(', '))})</th>
            </tr>
          </thead>
          <tbody>
            ${unf.groups
              .map(
                g => `
              <tr>
                ${unf.headerCols.map(c => `<td>${escapeHTML(g.header[c])}</td>`).join('')}
                <td class="unf-repeating-cell">
                  <div class="unf-nested-list">
                    ${g.items
                      .map(
                        item => `
                      <div class="unf-nested-item">
                        ${unf.repeatingCols.map(rc => `<span><strong>${escapeHTML(rc)}:</strong> ${escapeHTML(item[rc])}</span>`).join('')}
                      </div>
                    `
                      )
                      .join('')}
                  </div>
                </td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  function render1NFAndAnomalies() {
    const pkVal = Engine.validatePrimaryKey(globalState.primaryKeys, globalState.columns, globalState.fds, globalState.rawData);
    const valBox = document.getElementById('pk-validation-box');
    valBox.className = `validation-box status-${pkVal.status}`;

    const iconMap = {
      valid: 'circle-check',
      warning: 'triangle-exclamation',
      invalid: 'circle-exclamation'
    };

    const ckHtml =
      pkVal.candidateKeys.length > 0
        ? `
        <div class="ck-suggestions no-print">
          <strong>Saran Candidate Key:</strong>
          ${pkVal.candidateKeys
            .map(
              (ck, idx) => `
            <button type="button" class="btn-ck-chip" data-apply-ck="${idx}" title="Gunakan sebagai Primary Key">
              {${escapeHTML(ck.join(', '))}}
            </button>
          `
            )
            .join('')}
        </div>
      `
        : '';

    valBox.innerHTML = `
      <div>
        <i class="fa-solid fa-${iconMap[pkVal.status]}" aria-hidden="true"></i>
        <strong>Validasi Primary Key:</strong>
        ${pkVal.messages.map(m => `<div style="margin-top:3px;">${escapeHTML(m)}</div>`).join('')}
      </div>
      ${ckHtml}
    `;

    valBox.querySelectorAll('button[data-apply-ck]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.applyCk, 10);
        globalState.primaryKeys = [...pkVal.candidateKeys[idx]];
        renderUNFSection();
        render1NFAndAnomalies();
        persistSession();
        showToast(`Primary Key diatur ke {${globalState.primaryKeys.join(', ')}}.`, 'success');
      });
    });

    const containerBtns = document.getElementById('pk-selector-buttons');
    containerBtns.innerHTML = globalState.columns
      .map((col, i) => {
        const isPK = globalState.primaryKeys.includes(col);
        return `<button type="button" data-pk-index="${i}" class="btn ${isPK ? 'btn-primary' : 'btn-secondary'} btn-compact" aria-pressed="${isPK}">
          ${isPK ? 'PK: ' : ''}${escapeHTML(col)}
        </button>`;
      })
      .join('');
    containerBtns.querySelectorAll('button[data-pk-index]').forEach(b => {
      b.addEventListener('click', () => {
        const colName = globalState.columns[Number(b.dataset.pkIndex)];
        if (globalState.primaryKeys.includes(colName)) {
          globalState.primaryKeys = globalState.primaryKeys.filter(k => k !== colName);
        } else {
          globalState.primaryKeys.push(colName);
        }
        renderUNFSection();
        render1NFAndAnomalies();
        persistSession();
      });
    });

    const table = document.getElementById('table-1nf');
    table.querySelector('thead').innerHTML = `<tr>${globalState.columns
      .map(c => `<th>${globalState.primaryKeys.includes(c) ? `<span class="badge badge-pk">PK</span> ` : ''}${escapeHTML(c)}</th>`)
      .join('')}</tr>`;
    table.querySelector('tbody').innerHTML = globalState.rawData
      .map(row => `<tr>${row.map(cell => `<td>${escapeHTML(cell)}</td>`).join('')}</tr>`)
      .join('');

    const anomalies = Engine.detectAnomalies(globalState.columns, globalState.rawData, globalState.primaryKeys, globalState.fds);
    const anomalyPanel = document.getElementById('anomaly-panel');
    if (anomalies.items.length === 0) {
      anomalyPanel.innerHTML = `<div class="anomaly-card sev-ok"><h4><i class="fa-solid fa-circle-check" aria-hidden="true"></i> Belum Ada FD untuk Dianalisis</h4><p>Tambahkan Functional Dependencies pada tahap 02 untuk melihat simulasi anomali data.</p></div>`;
    } else {
      const iconByType = {
        redundancy: 'clone',
        update: 'pen-to-square',
        insert: 'plus-circle',
        delete: 'trash-can',
        clean: 'circle-check'
      };
      anomalyPanel.innerHTML = anomalies.items
        .map(
          item => `
        <div class="anomaly-card sev-${escapeHTML(item.severity)}">
          <h4><i class="fa-solid fa-${iconByType[item.type] || 'circle-info'}" aria-hidden="true"></i> ${escapeHTML(item.title)}</h4>
          <p>${escapeHTML(item.summary)}</p>
          <small>${escapeHTML(item.detail)}</small>
        </div>
      `
        )
        .join('');
    }
  }

  /* =========================================================
     STEP 04 & 05: 2NF, 3NF, BCNF & DIAGRAM ERD BERLABEL RELASI
     ========================================================= */
  function createHTMLTableElement(tableObj) {
    const { name, cols, pk = [], fk = [], pfk = [], description = '', references = [] } = tableObj;
    const uniqueRows = Exporters.projectUniqueRows(cols, globalState.columns, globalState.rawData);
    const mode = globalState.keyDisplayMode || 'academic';

    const refMap = {};
    references.forEach(r => {
      if (r && r.column) refMap[r.column] = r.refTable || '';
    });

    const headerBadges = [];
    const purePks = pk.filter(k => !fk.includes(k));
    const pureFks = fk.filter(k => !pk.includes(k));

    if (mode === 'academic') {
      if (purePks.length) headerBadges.push(`<span class="badge badge-pk">PK: ${escapeHTML(purePks.join(', '))}</span>`);
      if (pfk.length) headerBadges.push(`<span class="badge badge-pfk">PK+FK: ${escapeHTML(pfk.join(', '))}</span>`);
      if (pureFks.length) headerBadges.push(`<span class="badge badge-fk">FK: ${escapeHTML(pureFks.join(', '))}</span>`);
    } else {
      if (purePks.length) headerBadges.push(`<span class="badge badge-pk">PK: ${escapeHTML(purePks.join(', '))}</span>`);
      if (fk.length) headerBadges.push(`<span class="badge badge-fk">FK: ${escapeHTML(fk.join(', '))}</span>`);
    }

    let refInfoHtml = '';
    if (references.length > 0) {
      refInfoHtml = `
        <div class="table-rel-info">
          <strong>Referensi FK:</strong>
          ${references
            .map(r => `<code>${escapeHTML(r.column)}</code> &rarr; <strong>${escapeHTML(r.refTable)}(${escapeHTML(r.refColumn || r.column)})</strong>`)
            .join(' &middot; ')}
        </div>
      `;
    }

    return `
      <div class="norm-table-card">
        <div class="norm-table-header">
          <strong>${escapeHTML(name)}</strong>
          <div style="display:flex; gap:6px; flex-wrap:wrap;">${headerBadges.join('')}</div>
        </div>
        ${description ? `<p class="norm-table-desc">${escapeHTML(description)}</p>` : ''}
        <div class="table-wrapper">
          <table>
            <thead>
              <tr>
                ${cols
                  .map(col => {
                    const isPk = pk.includes(col);
                    const isFk = fk.includes(col);
                    const originTable = refMap[col] || '';
                    let badgeHtml = '';
                    let originHtml = '';

                    if (isPk && isFk) {
                      badgeHtml =
                        mode === 'academic'
                          ? '<span class="badge badge-pfk">PK+FK</span>'
                          : '<span class="badge badge-fk">FK</span>';
                      if (originTable) originHtml = `<span class="fk-origin-tag">asal: ${escapeHTML(originTable)}</span>`;
                    } else if (isFk) {
                      badgeHtml = '<span class="badge badge-fk">FK</span>';
                      if (originTable) originHtml = `<span class="fk-origin-tag">asal: ${escapeHTML(originTable)}</span>`;
                    } else if (isPk) {
                      badgeHtml = '<span class="badge badge-pk">PK</span>';
                    }

                    return `
                      <th>
                        <div class="th-col-title">${badgeHtml}<span>${escapeHTML(col)}</span></div>
                        ${originHtml}
                      </th>
                    `;
                  })
                  .join('')}
              </tr>
            </thead>
            <tbody>
              ${
                uniqueRows.length > 0
                  ? uniqueRows.map(row => `<tr>${row.map(cell => `<td>${escapeHTML(cell !== '' ? cell : '-')}</td>`).join('')}</tr>`).join('')
                  : `<tr><td colspan="${cols.length}" style="text-align:center; color: var(--ink-muted);">Tidak ada baris data</td></tr>`
              }
            </tbody>
          </table>
        </div>
        ${refInfoHtml}
      </div>
    `;
  }

  function renderVerificationBar(containerId, verif) {
    const el = document.getElementById(containerId);
    if (!verif) {
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden');
    el.innerHTML = `
      <span class="badge ${verif.isLosslessJoin ? 'badge-status' : 'badge-danger'}">
        <i class="fa-solid fa-${verif.isLosslessJoin ? 'circle-check' : 'triangle-exclamation'}" aria-hidden="true"></i>
        Lossless Join: ${verif.isLosslessJoin ? 'Terpenuhi' : 'Perlu Pemeriksaan'}
      </span>
      <span class="badge ${verif.isDependencyPreserving ? 'badge-status' : 'badge-fk'}">
        <i class="fa-solid fa-${verif.isDependencyPreserving ? 'circle-check' : 'circle-info'}" aria-hidden="true"></i>
        Dependency Preservation: ${verif.isDependencyPreserving ? 'Terpenuhi (100%)' : `${verif.unpreservedFDs.length} FD tidak terjaga langsung`}
      </span>
      <span class="badge ${verif.isAttributePreserving ? 'badge-status' : 'badge-danger'}">
        <i class="fa-solid fa-${verif.isAttributePreserving ? 'circle-check' : 'triangle-exclamation'}" aria-hidden="true"></i>
        Kelengkapan Atribut: ${verif.isAttributePreserving ? 'Lengkap' : 'Ada kolom hilang'}
      </span>
    `;
  }

  function process2NFAnd3NF() {
    if (globalState.primaryKeys.length === 0) {
      showToast('Pilih minimal satu Primary Key pada 1NF sebelum menjalankan normalisasi.', 'error');
      return;
    }

    const result = Engine.runFullNormalization(
      globalState.columns,
      globalState.primaryKeys,
      globalState.fds,
      globalState.rawData,
      globalState.suggestedTables3NF
    );

    globalState.normResult = result;
    globalState.tables2NF = result.tables2NF;
    globalState.tables3NF = result.tables3NF;
    globalState.tablesBCNF = result.bcnf.tables;

    document.getElementById('card-step-4').classList.remove('hidden');
    document.getElementById('card-step-5').classList.remove('hidden');
    rerenderNormalizedCards();

    const hasBcnfSplit = !result.bcnf.isAlreadyBCNF;
    const erdStageSel = document.getElementById('erd-stage-select');
    const erdStageLbl = document.getElementById('erd-stage-label');
    erdStageSel.classList.toggle('hidden', !hasBcnfSplit);
    erdStageLbl.classList.toggle('hidden', !hasBcnfSplit);
    if (!hasBcnfSplit) erdStageSel.value = '3nf';

    renderERDSection();
    globalState.maxStepReached = Math.max(globalState.maxStepReached, 5);
    switchStep(4);
    scrollToCard('card-step-4');
    persistSession();
    showToast(
      hasBcnfSplit
        ? 'Normalisasi 2NF, 3NF, BCNF, dan ERD selesai. Pelanggaran BCNF berhasil dipecah.'
        : 'Normalisasi 2NF, 3NF (memenuhi BCNF), dan ERD selesai dibuat.',
      'success'
    );
  }

  function rerenderNormalizedCards() {
    const result = globalState.normResult;
    if (!result) return;

    document.getElementById('steps-2nf-box').innerHTML = `
      <strong>Bukti Langkah 2NF:</strong>
      <ul>${result.steps2NF.map(s => `<li>${escapeHTML(s.summary)}</li>`).join('')}</ul>
    `;
    document.getElementById('tables-2nf-container').innerHTML = result.tables2NF.map(createHTMLTableElement).join('');

    document.getElementById('steps-3nf-box').innerHTML = `
      <strong>Bukti Langkah 3NF:</strong>
      <ul>${result.steps3NF.map(s => `<li>${escapeHTML(s.summary)}</li>`).join('')}</ul>
    `;
    renderVerificationBar('verification-3nf-box', result.verification3NF);
    document.getElementById('tables-3nf-container').innerHTML = result.tables3NF.map(createHTMLTableElement).join('');

    const bcnfStatusBox = document.getElementById('bcnf-status-box');
    const bcnfContainer = document.getElementById('tables-bcnf-container');
    if (result.bcnf.isAlreadyBCNF) {
      bcnfStatusBox.innerHTML = `
        <div class="validation-box status-valid">
          <i class="fa-solid fa-circle-check" aria-hidden="true"></i>
          <strong>Sudah Memenuhi BCNF:</strong> Seluruh relasi pada hasil 3NF tidak memiliki determinan non-superkey.
        </div>
      `;
      document.getElementById('verification-bcnf-box').classList.add('hidden');
      bcnfContainer.innerHTML = '';
    } else {
      bcnfStatusBox.innerHTML = `
        <div class="validation-box status-warning">
          <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
          <strong>Ditemukan Pelanggaran BCNF pada Skema 3NF:</strong>
          <ul style="padding-left:18px; margin-top:6px;">
            ${result.bcnf.violations.map(v => `<li>${escapeHTML(v.summary)}</li>`).join('')}
          </ul>
        </div>
      `;
      renderVerificationBar('verification-bcnf-box', result.verificationBCNF);
      bcnfContainer.innerHTML = result.bcnf.tables.map(createHTMLTableElement).join('');
    }
  }

  /* =========================================================
     STEP 05: MERMAID ERD + TABEL STATUS RELASI EKSPLISIT
     ========================================================= */
  async function renderERDSection() {
    const result = globalState.normResult;
    if (!result) return;
    const stageVal = document.getElementById('erd-stage-select').value;
    const dirSelect = document.getElementById('erd-direction-select');
    const direction = dirSelect ? dirSelect.value : 'TB';
    const tables = stageVal === 'bcnf' && !result.bcnf.isAlreadyBCNF ? result.bcnf.tables : result.tables3NF;

    currentMermaidCode = Exporters.generateMermaidERD(tables, globalState.columns, globalState.rawData, { direction });
    document.getElementById('mermaid-code-output').textContent = currentMermaidCode;

    renderErdRelationshipsSummary(tables);

    const container = document.getElementById('erd-diagram-container');
    if (typeof window.mermaid === 'undefined') {
      container.innerHTML = `
        <div style="text-align:center; padding:16px; color:var(--ink-muted); font-size:0.85rem;">
          Mermaid.js tidak tersedia pada mode offline. Salin kode sumber Mermaid di bawah untuk merender diagram secara eksternal.
        </div>
      `;
      return;
    }

    try {
      const renderId = `erd-diagram-svg-${++erdRenderSeq}`;
      const { svg } = await window.mermaid.render(renderId, currentMermaidCode);
      container.innerHTML = svg;
      const svgEl = container.querySelector('svg');
      if (svgEl) {
        svgEl.style.maxWidth = '100%';
        svgEl.style.height = 'auto';
        // Jalankan collision resolver setelah SVG masuk DOM agar koordinat CTM akurat
        applyErdLabelCollisionFix(svgEl);
      }
    } catch (err) {
      container.innerHTML = `
        <div style="text-align:center; padding:16px; color:var(--err-ink); font-size:0.84rem;">
          Gagal merender visualisasi ERD (${escapeHTML(err.message)}). Gunakan kode sumber Mermaid di bawah.
        </div>
      `;
    }
  }

  /**
   * Post-processor SVG untuk memastikan tidak ada label status relasi ERD yang saling menabrak
   * atau menimpa kotak entitas, sekaligus menambahkan latar tag rapi dan memperluas viewBox bila perlu.
   */
  function applyErdLabelCollisionFix(svgEl) {
    if (!svgEl || typeof svgEl.getScreenCTM !== 'function') return;
    const rootCtm = svgEl.getScreenCTM();
    if (!rootCtm) return;
    let invRoot;
    try {
      invRoot = rootCtm.inverse();
    } catch {
      return;
    }

    const svgNS = 'http://www.w3.org/2000/svg';

    function screenRectToSvg(rect) {
      const p1 = svgEl.createSVGPoint();
      p1.x = rect.left;
      p1.y = rect.top;
      const p2 = svgEl.createSVGPoint();
      p2.x = rect.right;
      p2.y = rect.bottom;
      const s1 = p1.matrixTransform(invRoot);
      const s2 = p2.matrixTransform(invRoot);
      return {
        x: Math.min(s1.x, s2.x),
        y: Math.min(s1.y, s2.y),
        width: Math.abs(s2.x - s1.x),
        height: Math.abs(s2.y - s1.y)
      };
    }

    // 1. Kumpulkan semua elemen label relasi (mendukung Mermaid v11 g.edgeLabel maupun klasik .relationshipLabel)
    const labelEntries = [];
    const edgeLabelGroups = [...svgEl.querySelectorAll('g.edgeLabel')].filter(g => g.textContent.trim().length > 0);

    if (edgeLabelGroups.length > 0) {
      edgeLabelGroups.forEach((g, idx) => {
        const rect = g.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;
        const box = screenRectToSvg(rect);
        labelEntries.push({ id: idx, mode: 'group', el: g, box });
      });
    } else {
      const relTexts = [...svgEl.querySelectorAll('text.relationshipLabel')];
      const relBoxes = [...svgEl.querySelectorAll('rect.relationshipLabelBox')];
      relTexts.forEach((textEl, idx) => {
        const rect = textEl.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;
        const box = screenRectToSvg(rect);
        // Cari rect.relationshipLabelBox yang pusatnya paling dekat dengan textEl
        let pairedRect = null;
        let minDist = Infinity;
        const tCx = box.x + box.width / 2;
        const tCy = box.y + box.height / 2;
        relBoxes.forEach(rb => {
          if (rb.dataset.rdnPaired) return;
          const rBox = screenRectToSvg(rb.getBoundingClientRect());
          const dist = Math.hypot(rBox.x + rBox.width / 2 - tCx, rBox.y + rBox.height / 2 - tCy);
          if (dist < minDist && dist < 40) {
            minDist = dist;
            pairedRect = rb;
          }
        });
        if (pairedRect) pairedRect.dataset.rdnPaired = '1';
        labelEntries.push({ id: idx, mode: 'classic', el: textEl, bgRect: pairedRect, box });
      });
    }

    if (labelEntries.length === 0) return;

    // 2. Kumpulkan kotak entitas (obstacle) agar label tidak menimpa tabel entitas
    const entityBoxes = [];
    const entityNodes = svgEl.querySelectorAll('g.node, g[id^="entity-"]');
    entityNodes.forEach(node => {
      const rect = node.getBoundingClientRect();
      if (rect.width > 10 && rect.height > 10) {
        entityBoxes.push(screenRectToSvg(rect));
      }
    });

    // 3. Jalankan 2D collision resolver
    const resolved = Exporters.resolveLabelBoxOverlaps(
      labelEntries.map(e => ({ id: e.id, ...e.box })),
      entityBoxes,
      { padX: 16, padY: 12, obsPad: 10, maxIterations: 100 }
    );

    const leaderLayer = document.createElementNS(svgNS, 'g');
    leaderLayer.setAttribute('class', 'rdn-erd-leaders');
    svgEl.appendChild(leaderLayer);

    // 4. Terapkan hasil pergeseran & rapikan background pill tiap label
    resolved.boxes.forEach((rb, idx) => {
      const entry = labelEntries[idx];
      const dx = rb.dx;
      const dy = rb.dy;

      // Garis penunjuk halus bila label digeser cukup jauh agar tetap jelas mengacu ke garis relasinya
      if (Math.hypot(dx, dy) > 16) {
        const line = document.createElementNS(svgNS, 'line');
        line.setAttribute('x1', (entry.box.x + entry.box.width / 2).toFixed(1));
        line.setAttribute('y1', (entry.box.y + entry.box.height / 2).toFixed(1));
        line.setAttribute('x2', (rb.x + rb.width / 2).toFixed(1));
        line.setAttribute('y2', (rb.y + rb.height / 2).toFixed(1));
        line.setAttribute('stroke', '#94A3B8');
        line.setAttribute('stroke-width', '1');
        line.setAttribute('stroke-dasharray', '3,2');
        leaderLayer.appendChild(line);
      }

      if (entry.mode === 'group') {
        const g = entry.el;
        // Bungkus / geser dalam koordinat parent melalui transform luar agar komposisi Mermaid tetap utuh
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          const prev = g.getAttribute('transform') || '';
          g.setAttribute('transform', `translate(${dx.toFixed(1)}, ${dy.toFixed(1)}) ${prev}`.trim());
        }
        // Pertegas background rect di dalam label agar teks selalu terbaca bersih di atas garis
        const innerBg = g.querySelector('rect');
        if (innerBg) {
          innerBg.setAttribute('fill', '#FFFFFF');
          innerBg.setAttribute('stroke', '#CBD5E1');
          innerBg.setAttribute('stroke-width', '1');
          innerBg.setAttribute('rx', '4');
          innerBg.setAttribute('ry', '4');
        }
        // Pindahkan ke depan agar berada di atas garis relasi
        if (g.parentNode) g.parentNode.appendChild(g);
      } else {
        const wrapper = document.createElementNS(svgNS, 'g');
        wrapper.setAttribute('class', 'rdn-classic-label');
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          wrapper.setAttribute('transform', `translate(${dx.toFixed(1)}, ${dy.toFixed(1)})`);
        }
        const parent = entry.el.parentNode;
        if (entry.bgRect) {
          entry.bgRect.setAttribute('fill', '#FFFFFF');
          entry.bgRect.setAttribute('stroke', '#CBD5E1');
          entry.bgRect.setAttribute('stroke-width', '1');
          entry.bgRect.setAttribute('rx', '4');
          entry.bgRect.setAttribute('ry', '4');
          wrapper.appendChild(entry.bgRect);
        }
        wrapper.appendChild(entry.el);
        if (parent) parent.appendChild(wrapper);
      }
    });

    // 5. Perluas viewBox jika ada label yang tergeser keluar batas viewBox awal
    const vbAttr = svgEl.getAttribute('viewBox');
    if (vbAttr) {
      const parts = vbAttr.split(/[\s,]+/).map(Number);
      if (parts.length === 4 && parts.every(Number.isFinite)) {
        let [minX, minY, vbW, vbH] = parts;
        let maxX = minX + vbW;
        let maxY = minY + vbH;
        const margin = 20;

        resolved.boxes.forEach(rb => {
          minX = Math.min(minX, rb.x - margin);
          minY = Math.min(minY, rb.y - margin);
          maxX = Math.max(maxX, rb.x + rb.width + margin);
          maxY = Math.max(maxY, rb.y + rb.height + margin);
        });

        svgEl.setAttribute(
          'viewBox',
          `${minX.toFixed(1)} ${minY.toFixed(1)} ${(maxX - minX).toFixed(1)} ${(maxY - minY).toFixed(1)}`
        );
      }
    }
  }

  function renderErdRelationshipsSummary(tables) {
    const summaryEl = document.getElementById('erd-relations-summary');
    const relInfo = Exporters.extractErdRelationships(tables);

    if (relInfo.edges.length === 0) {
      summaryEl.innerHTML = `<p class="muted-text">Skema ini hanya memiliki 1 tabel sehingga tidak terdapat relasi Foreign Key antar entitas.</p>`;
      return;
    }

    const rowsHtml = relInfo.edges
      .map(
        edge => `
      <tr>
        <td><strong>${escapeHTML(edge.parentTable)}</strong></td>
        <td style="text-align:center;"><span class="erd-rel-card-tag">${escapeHTML(edge.cardinality)}</span></td>
        <td><strong>${escapeHTML(edge.childTable)}</strong></td>
        <td><code>${escapeHTML(edge.column)}</code></td>
        <td style="white-space:normal;">${escapeHTML(edge.description)}</td>
      </tr>
    `
      )
      .join('');

    const mnNotesHtml = relInfo.manyToManyBridges
      .map(
        b => `
      <div class="erd-mn-note">
        <strong>Relasi Konseptual M:N:</strong> ${escapeHTML(b.summary)}
      </div>
    `
      )
      .join('');

    summaryEl.innerHTML = `
      <div class="table-wrapper">
        <table>
          <thead>
            <tr>
              <th>Entitas Induk (1)</th>
              <th style="text-align:center;">Status Relasi</th>
              <th>Entitas Anak (N / 1)</th>
              <th>Kolom Penghubung</th>
              <th>Keterangan</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
      ${mnNotesHtml}
    `;
  }

  function downloadErdSvg() {
    const svgEl = document.querySelector('#erd-diagram-container svg');
    if (!svgEl) {
      showToast('Diagram ERD SVG belum tersedia.', 'error');
      return;
    }
    const serializer = new XMLSerializer();
    let svgStr = serializer.serializeToString(svgEl);
    if (!svgStr.includes('xmlns=')) {
      svgStr = svgStr.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
    }
    downloadFile(svgStr, 'erd_normalisasi.svg', 'image/svg+xml');
    showToast('Diagram ERD (.svg) diunduh.', 'success');
  }

  function downloadErdPng() {
    const svgEl = document.querySelector('#erd-diagram-container svg');
    if (!svgEl) {
      showToast('Diagram ERD belum tersedia untuk diekspor ke PNG.', 'error');
      return;
    }

    const clone = svgEl.cloneNode(true);
    const bbox = svgEl.getBoundingClientRect();
    const viewBox =
      svgEl.viewBox && svgEl.viewBox.baseVal && svgEl.viewBox.baseVal.width > 0
        ? svgEl.viewBox.baseVal
        : { width: bbox.width || 900, height: bbox.height || 500 };

    const width = Math.ceil(viewBox.width);
    const height = Math.ceil(viewBox.height);
    clone.setAttribute('width', String(width));
    clone.setAttribute('height', String(height));
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

    const svgStr = new XMLSerializer().serializeToString(clone);
    const encoded = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgStr);
    const img = new Image();
    img.onload = () => {
      const scale = 2;
      const canvas = document.createElement('canvas');
      canvas.width = width * scale;
      canvas.height = height * scale;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0, width, height);

      try {
        const pngUrl = canvas.toDataURL('image/png');
        const a = document.createElement('a');
        a.href = pngUrl;
        a.download = 'erd_normalisasi.png';
        document.body.appendChild(a);
        a.click();
        a.remove();
        showToast('Diagram ERD (.png resolusi 2x) diunduh.', 'success');
      } catch {
        showToast('Browser membatasi ekspor PNG untuk SVG ini; silakan gunakan Unduh SVG.', 'error');
      }
    };
    img.onerror = () => showToast('Gagal mengonversi ERD ke PNG. Gunakan Unduh SVG.', 'error');
    img.src = encoded;
  }

  /* =========================================================
     STEP 06: SQL MULTI-DIALEK, DBML & LAPORAN
     ========================================================= */
  function generateSQLExport() {
    if (!globalState.normResult) {
      showToast('Jalankan normalisasi 2NF & 3NF terlebih dahulu.', 'error');
      return;
    }

    document.getElementById('card-step-6').classList.remove('hidden');

    const hasBcnfSplit = !globalState.normResult.bcnf.isAlreadyBCNF;
    const stageGroup = document.getElementById('export-stage-group');
    stageGroup.classList.toggle('hidden', !hasBcnfSplit);
    if (!hasBcnfSplit) {
      globalState.useBcnfForExport = false;
      document.getElementById('export-stage-select').value = '3nf';
    }

    const summaryContainer = document.getElementById('all-stages-summary');
    const summaryParts = [
      `
      <div>
        <h4 style="margin-bottom:8px;">1. Unnormalized Form (UNF)</h4>
        <div class="proof-panel">
          <strong>Atribut Terdeteksi (${globalState.columns.length}):</strong> ${escapeHTML(globalState.columns.join(', '))}
        </div>
      </div>
      `,
      `
      <div>
        <h4 style="margin-bottom:8px;">2. First Normal Form (1NF)</h4>
        ${createHTMLTableElement({
          name: 'Tabel_1NF_Atomik',
          cols: globalState.columns,
          pk: globalState.primaryKeys,
          fk: [],
          pfk: [],
          description: 'Data universal dalam bentuk tabel beranggotakan nilai atomik.',
          references: []
        })}
      </div>
      `,
      `
      <div>
        <h4 style="margin-bottom:8px;">3. Second Normal Form (2NF)</h4>
        ${globalState.tables2NF.map(createHTMLTableElement).join('')}
      </div>
      `,
      `
      <div>
        <h4 style="margin-bottom:8px;">4. Third Normal Form (3NF)</h4>
        ${globalState.tables3NF.map(createHTMLTableElement).join('')}
      </div>
      `
    ];

    if (hasBcnfSplit) {
      summaryParts.push(`
        <div>
          <h4 style="margin-bottom:8px;">5. Boyce-Codd Normal Form (BCNF)</h4>
          ${globalState.tablesBCNF.map(createHTMLTableElement).join('')}
        </div>
      `);
    }

    summaryContainer.innerHTML = summaryParts.join('');
    refreshExportOutputs();

    switchStep(6);
    scrollToCard('card-step-6');
    persistSession();
    showToast('SQL multi-dialek, DBML, dan opsi laporan siap diekspor.', 'success');
  }

  function getActiveExportTarget() {
    const useBcnf = globalState.useBcnfForExport && globalState.normResult && !globalState.normResult.bcnf.isAlreadyBCNF;
    return {
      tables: useBcnf ? globalState.tablesBCNF : globalState.tables3NF,
      stageLabel: useBcnf ? 'BCNF' : '3NF'
    };
  }

  function refreshExportOutputs() {
    const { tables, stageLabel } = getActiveExportTarget();
    const sql = Exporters.generateSQL(tables, globalState.columns, globalState.rawData, {
      dialect: globalState.sqlDialect,
      includeInserts: globalState.includeInsertSql,
      stageLabel
    });
    currentDbmlCode = Exporters.generateDBML(tables, globalState.columns, globalState.rawData);

    document.getElementById('sql-output').innerText = sql;
    document.getElementById('dbml-output').textContent = currentDbmlCode;
  }

  function downloadMarkdownReport() {
    if (!globalState.normResult) return;
    const { tables, stageLabel } = getActiveExportTarget();
    const md = Exporters.generateMarkdownReport(globalState, globalState.normResult, tables, stageLabel);
    downloadFile(md, 'laporan_normalisasi_db.md', 'text/markdown');
    showToast('Laporan lengkap (.md) diunduh.', 'success');
  }

  function exportSchemaJSON() {
    if (!globalState.normResult) return;
    const payload = {
      exportedAt: new Date().toISOString(),
      dialect: globalState.sqlDialect,
      fds: globalState.fds,
      primaryKeys: globalState.primaryKeys,
      candidateKeys: globalState.normResult.candidateKeys,
      verification3NF: globalState.normResult.verification3NF,
      isAlreadyBCNF: globalState.normResult.bcnf.isAlreadyBCNF,
      schema2NF: globalState.tables2NF,
      schema3NF: globalState.tables3NF,
      schemaBCNF: globalState.tablesBCNF
    };
    downloadFile(JSON.stringify(payload, null, 2), 'schema_normalisasi.json', 'application/json');
    showToast('Skema JSON diekspor.', 'success');
  }
})();
