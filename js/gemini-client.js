(function (root, factory) {
  const exportsObj = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  }
  if (root) {
    root.RDN = root.RDN || {};
    root.RDN.Gemini = exportsObj;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
  const PREFERRED_FLASH_MODELS = [
    'gemini-3.5-flash-lite',
    'gemini-3.5-flash',
    'gemini-flash-latest',
    'gemini-2.5-flash-lite',
    'gemini-2.5-flash',
    'gemini-2.0-flash'
  ];
  const PREFERRED_PRO_MODELS = [
    'gemini-3.5-pro',
    'gemini-pro-latest',
    'gemini-2.5-pro'
  ];
  const PREFERRED_MODELS = [...PREFERRED_FLASH_MODELS, ...PREFERRED_PRO_MODELS];

  const DISCOVERY_TIMEOUT_MS = 8000;
  const PER_MODEL_IMAGE_TIMEOUT_MS = 38000;
  const PER_MODEL_PDF_TIMEOUT_MS = 55000;
  const PER_MODEL_PRO_TIMEOUT_MS = 70000;
  const TOTAL_ANALYZE_TIMEOUT_MS = 120000;
  const ANALYZE_TIMEOUT_MS = TOTAL_ANALYZE_TIMEOUT_MS;

  let resolvedModel = null; // { key, pref, name }
  let cachedDiscoveredModels = null; // { key, models: [{id, displayName, family, version}], cachedAt }

  function resetResolvedModel() {
    resolvedModel = null;
    cachedDiscoveredModels = null;
  }

  /**
   * Error terstruktur agar UI dapat menampilkan penyebab konkret, saran perbaikan,
   * serta jejak teknis percobaan model.
   */
  class GeminiAnalysisError extends Error {
    constructor({ code, title, message, suggestion, technicalDetails = '', attempts = [], canRetry = true, openApiKey = false }) {
      super(message);
      this.name = 'GeminiAnalysisError';
      this.code = code;
      this.title = title;
      this.suggestion = suggestion;
      this.technicalDetails = technicalDetails;
      this.attempts = attempts;
      this.canRetry = canRetry;
      this.openApiKey = openApiKey;
    }
  }

  function classifyHttpError(status, apiMessage, modelName) {
    const raw = String(apiMessage || '').trim();
    const lower = raw.toLowerCase();

    if (status === 401 || (status === 400 && /api[_ ]?key/i.test(lower))) {
      return {
        code: 'INVALID_API_KEY',
        title: 'API Key Gemini Tidak Valid',
        message: 'Google API menolak kunci yang terpasang karena tidak valid atau salah salin.',
        suggestion: 'Buka pengaturan "API Key Gemini", pastikan tidak ada spasi berlebih, lalu klik "Uji Koneksi".',
        retryable: false,
        fallbackable: false,
        openApiKey: true
      };
    }

    if (status === 403) {
      return {
        code: 'FORBIDDEN',
        title: 'Akses API Key Ditolak (403)',
        message: 'API Key Anda tidak memiliki izin untuk mengakses model Gemini atau dibatasi wilayah/proyek Google Cloud.',
        suggestion: 'Periksa status API Key di Google AI Studio (aistudio.google.com/app/apikey) dan pastikan Generative Language API aktif.',
        retryable: false,
        fallbackable: false,
        openApiKey: true
      };
    }

    if (status === 413 || /payload|request entity too large|exceeds the maximum/i.test(lower)) {
      return {
        code: 'PAYLOAD_TOO_LARGE',
        title: 'Ukuran Berkas Terlalu Besar',
        message: 'Ukuran berkas melebihi batas payload langsung API Gemini.',
        suggestion: 'Kompres PDF atau ambil halaman yang memuat tabel/kamus data saja, atau ubah halaman tersebut ke gambar JPG/PNG.',
        retryable: false,
        fallbackable: false,
        openApiKey: false
      };
    }

    if (status === 429 || /quota|rate limit|resource_exhausted/i.test(lower)) {
      return {
        code: 'RATE_LIMIT',
        title: 'Kuota / Batas Permintaan API Habis (429)',
        message: `Model ${modelName} sedang mencapai batas permintaan per menit atau kuota harian akun gratis Anda.`,
        suggestion: 'Tunggu 30 sampai 60 detik lalu coba lagi, atau gunakan API Key dari proyek Google AI Studio lain. Anda juga bisa memakai tab CSV/Manual tanpa batas kuota.',
        retryable: true,
        fallbackable: true,
        openApiKey: false
      };
    }

    if (status === 503 || status === 500 || status === 502 || status === 504 || /overloaded|unavailable/i.test(lower)) {
      return {
        code: 'SERVER_BUSY',
        title: `Server Gemini Sedang Padat (${status})`,
        message: `Layanan Google Gemini untuk model ${modelName} sedang sibuk atau sementara tidak merespons.`,
        suggestion: 'Coba klik "Coba Lagi" dalam beberapa detik. Sistem juga sudah mencoba berpindah ke model cadangan secara otomatis.',
        retryable: true,
        fallbackable: true,
        openApiKey: false
      };
    }

    if (status === 404 || /no longer available|not found|deprecated|update your code/i.test(lower)) {
      return {
        code: 'MODEL_UNAVAILABLE',
        title: `Model ${modelName} Tidak Tersedia`,
        message: `Model ${modelName} tidak aktif untuk akun ini.`,
        suggestion: 'Sistem akan mencoba model alternatif secara otomatis.',
        retryable: false,
        fallbackable: true,
        openApiKey: false
      };
    }

    if (status === 400) {
      if (/unable to process input|invalid image|corrupt|pdf|document/i.test(lower)) {
        return {
          code: 'INVALID_DOCUMENT',
          title: 'Dokumen Tidak Dapat Dibaca oleh Gemini (400)',
          message: 'Berkas gambar atau PDF kemungkinan rusak, terenkripsi/terkunci sandi, atau formatnya tidak valid.',
          suggestion: 'Pastikan PDF tidak diproteksi password, atau ekspor halaman dokumen menjadi gambar JPG/PNG yang jelas lalu unggah ulang.',
          retryable: false,
          fallbackable: false,
          openApiKey: false
        };
      }
      return {
        code: 'BAD_REQUEST',
        title: 'Permintaan Ditolak oleh Google API (400)',
        message: raw || 'Format permintaan atau berkas tidak diterima oleh endpoint Gemini.',
        suggestion: 'Periksa kembali berkas yang diunggah dan pastikan API Key valid.',
        retryable: false,
        fallbackable: /thinking/i.test(lower),
        openApiKey: false
      };
    }

    return {
      code: `HTTP_${status}`,
      title: `Gagal Terhubung ke Gemini (HTTP ${status})`,
      message: raw || `Server Google API mengembalikan status ${status}.`,
      suggestion: 'Coba ulangi permintaan beberapa saat lagi.',
      retryable: true,
      fallbackable: true,
      openApiKey: false
    };
  }

  function classifyRuntimeError(err, context = {}) {
    if (err instanceof GeminiAnalysisError) return err;

    const msg = String(err?.message || err || '');
    const lower = msg.toLowerCase();

    if (err?.name === 'UserAbortError') {
      return new GeminiAnalysisError({
        code: 'USER_CANCELLED',
        title: 'Analisis Dibatalkan',
        message: 'Proses analisis dokumen dibatalkan oleh pengguna.',
        suggestion: 'Anda dapat mengklik tombol ekstrak lagi kapan saja.',
        canRetry: true
      });
    }

    if (err?.name === 'TimeoutError' || /timeout|timed out/i.test(lower)) {
      const isPdf = context.mimeType === 'application/pdf';
      const sizeKB = Math.round((context.payloadBytes || 0) / 1024);
      return new GeminiAnalysisError({
        code: 'TIMEOUT',
        title: 'Waktu Tunggu Respons AI Habis (Timeout)',
        message: `Server Gemini tidak selesai memproses berkas (${sizeKB} KB) dalam batas waktu setelah mencoba ${context.attempts?.length || 1} model.`,
        suggestion: isPdf
          ? 'PDF berukuran besar atau memiliki banyak halaman membutuhkan waktu proses lebih lama. Ekstrak 1 sampai 3 halaman yang relevan saja, atau ubah halaman tabel menjadi gambar JPG/PNG, lalu coba lagi.'
          : 'Koneksi internet sedang melambat atau server Gemini sedang padat. Pastikan koneksi stabil lalu klik "Coba Lagi", atau potong (crop) gambar fokus ke area tabel saja.',
        technicalDetails: msg,
        attempts: context.attempts || [],
        canRetry: true
      });
    }

    if (err?.name === 'TypeError' && /fetch|network|load failed/i.test(lower)) {
      return new GeminiAnalysisError({
        code: 'NETWORK_ERROR',
        title: 'Gangguan Koneksi Jaringan',
        message: 'Browser gagal menjangkau server Google API (generativelanguage.googleapis.com).',
        suggestion: 'Periksa koneksi internet Anda, nonaktifkan sementara pemblokir iklan/VPN/proxy yang memblokir domain Google API, lalu klik "Coba Lagi".',
        technicalDetails: msg,
        attempts: context.attempts || [],
        canRetry: true
      });
    }

    if (err instanceof SyntaxError || /json/i.test(lower)) {
      return new GeminiAnalysisError({
        code: 'INVALID_JSON',
        title: 'Format Keluaran AI Tidak Valid',
        message: 'AI mengembalikan jawaban yang terpotong atau bukan JSON terstruktur.',
        suggestion: 'Klik "Coba Lagi". Jika dokumen berisi banyak tabel sekaligus, unggah satu tabel atau satu halaman yang lebih fokus.',
        technicalDetails: msg,
        attempts: context.attempts || [],
        canRetry: true
      });
    }

    return new GeminiAnalysisError({
      code: 'UNKNOWN_ERROR',
      title: 'Analisis Dokumen Gagal',
      message: msg || 'Terjadi kesalahan tidak terduga saat memproses dokumen.',
      suggestion: 'Coba ulangi permintaan atau periksa detail teknis di bawah.',
      technicalDetails: msg,
      attempts: context.attempts || [],
      canRetry: true
    });
  }

  async function readApiError(response) {
    try {
      const body = await response.json();
      return body.error?.message || '';
    } catch {
      return '';
    }
  }

  function extractGeminiText(result) {
    const blockReason = result?.promptFeedback?.blockReason;
    if (blockReason) {
      throw new GeminiAnalysisError({
        code: 'SAFETY_BLOCKED',
        title: 'Dokumen Diblokir Filter Keamanan Gemini',
        message: `Google Gemini menolak memproses dokumen ini (alasan: ${blockReason}).`,
        suggestion: 'Sensor data sensitif (seperti nomor kartu/identitas rahasia) atau gunakan tab Impor CSV / Manual.',
        canRetry: false
      });
    }

    const candidate = result?.candidates?.[0];
    const text = candidate?.content?.parts
      ?.filter(part => !part.thought)
      .map(part => part.text || '')
      .join('')
      .trim();

    if (!text) {
      const finish = candidate?.finishReason;
      throw new GeminiAnalysisError({
        code: 'EMPTY_RESPONSE',
        title: 'AI Tidak Mengembalikan Hasil Ekstraksi',
        message: finish
          ? `Gemini menghentikan proses tanpa keluaran (alasan: ${finish}).`
          : 'Gemini mengembalikan respons kosong.',
        suggestion: 'Pastikan gambar/PDF tidak buram dan memang memuat teks atau struktur tabel, lalu coba lagi.',
        technicalDetails: finish ? `finishReason=${finish}` : 'empty candidates[0].content.parts',
        canRetry: true
      });
    }
    return text;
  }

  function parseJsonFromText(text) {
    let clean = String(text || '').replace(/```(?:json)?/gi, '').trim();
    const starts = [clean.indexOf('{'), clean.indexOf('[')].filter(i => i !== -1);
    if (starts.length) {
      const start = Math.min(...starts);
      const end = Math.max(clean.lastIndexOf('}'), clean.lastIndexOf(']'));
      if (end > start) clean = clean.substring(start, end + 1);
    }
    return JSON.parse(clean);
  }

  function sanitizeFDs(fds) {
    if (!Array.isArray(fds)) return [];
    const toArr = v =>
      (Array.isArray(v) ? v : String(v || '').split(','))
        .map(s => String(s).trim())
        .filter(Boolean);
    return fds
      .map(fd => ({ lhs: toArr(fd && fd.lhs), rhs: toArr(fd && fd.rhs) }))
      .filter(fd => fd.lhs.length && fd.rhs.length);
  }

  async function fetchWithTimeout(url, options, timeoutMs, externalSignal) {
    const controller = new AbortController();
    let timedOut = false;
    let userAborted = false;

    const onExternalAbort = () => {
      userAborted = true;
      controller.abort();
    };
    if (externalSignal) {
      if (externalSignal.aborted) {
        const abortErr = new Error('Dibatalkan oleh pengguna');
        abortErr.name = 'UserAbortError';
        throw abortErr;
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } catch (err) {
      if (userAborted) {
        const abortErr = new Error('Dibatalkan oleh pengguna');
        abortErr.name = 'UserAbortError';
        throw abortErr;
      }
      if (timedOut) {
        const timeoutErr = new Error(`Batas waktu ${Math.round(timeoutMs / 1000)} detik terlampaui`);
        timeoutErr.name = 'TimeoutError';
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }

  async function testApiKeyConnection(key) {
    try {
      const res = await fetchWithTimeout(
        `${GEMINI_BASE_URL}/models?pageSize=5&key=${encodeURIComponent(key)}`,
        { method: 'GET' },
        12000
      );
      if (!res.ok) {
        const details = await readApiError(res);
        const info = classifyHttpError(res.status, details, 'models');
        throw new GeminiAnalysisError({
          code: info.code,
          title: info.title,
          message: info.message,
          suggestion: info.suggestion,
          technicalDetails: details || `HTTP ${res.status}`,
          openApiKey: info.openApiKey
        });
      }
      return true;
    } catch (err) {
      throw classifyRuntimeError(err);
    }
  }

  function parseModelVersion(modelId) {
    const m = String(modelId || '').match(/gemini-(\d+(?:\.\d+)?)/i);
    return m ? parseFloat(m[1]) : 0;
  }

  function classifyModelFamily(modelId) {
    const lower = String(modelId || '').toLowerCase();
    if (lower.includes('pro')) return 'pro';
    if (lower.includes('flash')) return 'flash';
    return 'other';
  }

  /**
   * Menyaring model multimodal generateContent yang relevan dari respons /v1beta/models
   * dan mengurutkannya dari versi Gemini terbaru.
   */
  function sortAndFilterModels(rawModels) {
    const excludedRe = /(imagen|veo|tts|live|audio|embed|aqa|bison|gecko|robotics|computer-use|learnlm|gemma|nano|transcribe|-image(?:$|-)|image-generation|image-preview)/i;
    const seen = new Set();

    return (rawModels || [])
      .filter(m => {
        if (!m || !m.name) return false;
        const methods = m.supportedGenerationMethods || [];
        if (methods.length > 0 && !methods.includes('generateContent')) return false;
        const id = String(m.name).replace(/^models\//, '');
        if (!/^gemini/i.test(id)) return false;
        if (excludedRe.test(id)) return false;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .map(m => {
        const id = String(m.name).replace(/^models\//, '');
        const isStable = !/(exp|preview|001|002|-\d{2}-\d{2}|-\d{4})/i.test(id);
        return {
          id,
          displayName: m.displayName || id,
          family: classifyModelFamily(id),
          version: parseModelVersion(id),
          isStable
        };
      })
      .sort((a, b) => {
        if (b.version !== a.version) return b.version - a.version;
        if (a.isStable !== b.isStable) return a.isStable ? -1 : 1;
        return a.id.localeCompare(b.id);
      });
  }

  /**
   * Mengambil daftar model Gemini aktif langsung dari akun API Key pengguna.
   */
  async function listAvailableModels(key, signal, forceRefresh = false) {
    const now = Date.now();
    if (
      !forceRefresh &&
      cachedDiscoveredModels &&
      cachedDiscoveredModels.key === key &&
      now - cachedDiscoveredModels.cachedAt < 10 * 60 * 1000
    ) {
      return [...cachedDiscoveredModels.models];
    }

    const res = await fetchWithTimeout(
      `${GEMINI_BASE_URL}/models?pageSize=200&key=${encodeURIComponent(key)}`,
      { method: 'GET' },
      DISCOVERY_TIMEOUT_MS,
      signal
    );

    if (!res.ok) {
      const details = await readApiError(res);
      const info = classifyHttpError(res.status, details, 'models');
      throw new GeminiAnalysisError({
        code: info.code,
        title: info.title,
        message: info.message,
        suggestion: info.suggestion,
        technicalDetails: details || `HTTP ${res.status}`,
        openApiKey: info.openApiKey
      });
    }

    const body = await res.json();
    const models = sortAndFilterModels(body.models || []);
    cachedDiscoveredModels = { key, models, cachedAt: now };
    return [...models];
  }

  /**
   * Menyusun urutan kandidat model berdasarkan preferensi pengguna:
   * - 'auto-fast' : Flash terbaru -> Pro terbaru
   * - 'auto-pro'  : Pro terbaru -> Flash terbaru (fallback saat kuota Pro habis)
   * - '<modelId>' : Model pilihan langsung -> Flash terbaru -> Pro terbaru
   */
  function orderCandidatesByPreference(discoveredModels, preference = 'auto-fast') {
    const pref = String(preference || 'auto-fast').trim() || 'auto-fast';
    const availableIds = (discoveredModels || []).map(m => m.id);

    const flashDiscovered = (discoveredModels || []).filter(m => m.family === 'flash').map(m => m.id);
    const proDiscovered = (discoveredModels || []).filter(m => m.family === 'pro').map(m => m.id);
    const otherDiscovered = (discoveredModels || []).filter(m => m.family === 'other').map(m => m.id);

    const flashPool = [...new Set([...flashDiscovered, ...PREFERRED_FLASH_MODELS])];
    const proPool = [...new Set([...proDiscovered, ...PREFERRED_PRO_MODELS])];

    if (pref === 'auto-pro') {
      return [...new Set([...proPool, ...flashPool, ...otherDiscovered])];
    }

    if (pref !== 'auto-fast') {
      // Model spesifik dipilih langsung oleh pengguna
      const chosenFirst = [pref];
      const fallback = classifyModelFamily(pref) === 'pro'
        ? [...proPool, ...flashPool]
        : [...flashPool, ...proPool];
      return [...new Set([...chosenFirst, ...fallback, ...availableIds])];
    }

    // Default: auto-fast
    return [...new Set([...flashPool, ...proPool, ...otherDiscovered])];
  }

  async function getCandidateModels(key, signal, modelPreference = 'auto-fast') {
    const pref = String(modelPreference || 'auto-fast').trim() || 'auto-fast';
    let discovered = [];

    try {
      discovered = await listAvailableModels(key, signal, false);
    } catch (err) {
      if (err.name === 'UserAbortError') throw err;
      // Lanjut dengan daftar fallback bawaan bila discovery gagal/lambat
    }

    const ordered = orderCandidatesByPreference(discovered, pref);
    if (resolvedModel && resolvedModel.key === key && resolvedModel.pref === pref) {
      return [resolvedModel.name, ...ordered.filter(m => m !== resolvedModel.name)];
    }
    return ordered;
  }

  function buildGenerationConfig(modelName, allowThinkingConfig = true) {
    const cfg = {
      temperature: 0.15,
      maxOutputTokens: 4096,
      responseMimeType: 'application/json'
    };
    const isFlash = /flash/i.test(modelName);
    // Matikan thinking budget khusus pada seri Flash 2.5/3.x agar ekstraksi JSON merespons cepat.
    // Model Pro tidak dipaksa thinkingBudget: 0 karena seri Pro umumnya mewajibkan mode thinking.
    if (allowThinkingConfig && isFlash && /^gemini-(?:2\.5|3|4)/i.test(modelName)) {
      cfg.thinkingConfig = { thinkingBudget: 0 };
    }
    return cfg;
  }

  async function callGemini(apiKey, parts, options = {}) {
    const signal = options.signal || null;
    const baseTimeoutMs = options.perModelTimeoutMs || PER_MODEL_IMAGE_TIMEOUT_MS;
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const maxRealAttempts = options.maxAttempts || 3;
    const modelPreference = options.modelPreference || 'auto-fast';

    const candidates = [...(await getCandidateModels(apiKey, signal, modelPreference))];
    const attempts = [];
    let realAttemptCount = 0;
    let lastError = null;

    for (let i = 0; i < candidates.length && realAttemptCount < maxRealAttempts && attempts.length < 8; i++) {
      const model = candidates[i];
      const isProModel = /pro/i.test(model);
      const effectiveTimeoutMs = isProModel ? Math.max(baseTimeoutMs, PER_MODEL_PRO_TIMEOUT_MS) : baseTimeoutMs;
      const started = Date.now();
      if (onProgress) {
        onProgress({
          stage: realAttemptCount === 0 && i === 0 ? `Menghubungi model ${model}...` : `Mencoba model cadangan ${model}...`,
          model,
          attemptIndex: realAttemptCount + 1,
          totalCandidates: maxRealAttempts
        });
      }

      let useThinkingFlag = true;
      for (let subTry = 0; subTry < 2; subTry++) {
        try {
          const response = await fetchWithTimeout(
            `${GEMINI_BASE_URL}/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                contents: [{ role: 'user', parts }],
                generationConfig: buildGenerationConfig(model, useThinkingFlag)
              })
            },
            effectiveTimeoutMs,
            signal
          );

          const elapsedSec = ((Date.now() - started) / 1000).toFixed(1);

          if (!response.ok) {
            const errDetails = await readApiError(response);

            if (response.status === 400 && useThinkingFlag && /thinking/i.test(errDetails)) {
              useThinkingFlag = false;
              continue;
            }

            const recommendedMatch = errDetails.match(/models\/([a-zA-Z0-9_.-]+)/i);
            if (recommendedMatch && recommendedMatch[1]) {
              const recModel = recommendedMatch[1];
              const existingIdx = candidates.indexOf(recModel);
              if (existingIdx === -1) {
                candidates.splice(i + 1, 0, recModel);
              } else if (existingIdx > i + 1) {
                candidates.splice(existingIdx, 1);
                candidates.splice(i + 1, 0, recModel);
              }
            }

            const info = classifyHttpError(response.status, errDetails, model);
            attempts.push({ model, status: response.status, durationSec: elapsedSec, detail: errDetails || info.title });

            if (info.code !== 'MODEL_UNAVAILABLE') {
              realAttemptCount++;
            }

            const structured = new GeminiAnalysisError({
              code: info.code,
              title: info.title,
              message: info.message,
              suggestion: info.suggestion,
              technicalDetails: `[${model}] HTTP ${response.status}: ${errDetails || info.title}`,
              attempts: [...attempts],
              canRetry: info.retryable,
              openApiKey: info.openApiKey
            });

            if (info.fallbackable && i < candidates.length - 1 && realAttemptCount < maxRealAttempts) {
              lastError = structured;
              break;
            }
            throw structured;
          }

          const result = await response.json();
          const text = extractGeminiText(result);
          resolvedModel = { key: apiKey, pref: modelPreference, name: model };
          attempts.push({ model, status: 200, durationSec: elapsedSec, detail: 'OK' });
          return { text, model, attempts };
        } catch (err) {
          if (err.name === 'UserAbortError') {
            throw classifyRuntimeError(err);
          }

          const elapsedSec = ((Date.now() - started) / 1000).toFixed(1);
          if (err.name === 'TimeoutError') {
            realAttemptCount++;
            attempts.push({
              model,
              status: 'TIMEOUT',
              durationSec: elapsedSec,
              detail: `Melewati batas ${Math.round(effectiveTimeoutMs / 1000)} detik`
            });
            lastError = classifyRuntimeError(err, {
              mimeType: options.mimeType,
              payloadBytes: options.payloadBytes,
              attempts: [...attempts]
            });
            if (i < candidates.length - 1 && realAttemptCount < maxRealAttempts) {
              break;
            }
            throw lastError;
          }

          if (err instanceof GeminiAnalysisError) {
            throw err;
          }

          realAttemptCount++;
          attempts.push({ model, status: 'ERROR', durationSec: elapsedSec, detail: err.message });
          throw classifyRuntimeError(err, {
            mimeType: options.mimeType,
            payloadBytes: options.payloadBytes,
            attempts: [...attempts]
          });
        }
      }
    }

    throw (
      lastError ||
      new GeminiAnalysisError({
        code: 'NO_AVAILABLE_MODEL',
        title: 'Tidak Ada Model Gemini yang Merespons',
        message: 'Seluruh model cadangan yang dicoba gagal merespons permintaan.',
        suggestion: 'Periksa koneksi internet, kuota API Key, atau coba unggah dokumen yang lebih ringkas.',
        attempts,
        canRetry: true
      })
    );
  }

  /**
   * Optimasi gambar di sisi klien (browser) menggunakan Canvas sebelum dikirim ke Gemini:
   * memperkecil dimensi maks 1600px dan kompresi JPEG 0.82 agar unggahan cepat & bebas timeout.
   */
  function optimizeImageDataUrl(dataUrl, mimeType, originalBytes, maxDim = 1600, quality = 0.82) {
    return new Promise(resolve => {
      if (
        typeof document === 'undefined' ||
        typeof Image === 'undefined' ||
        mimeType === 'application/pdf' ||
        !String(mimeType || '').startsWith('image/')
      ) {
        resolve({
          base64: dataUrl.split(',')[1],
          mimeType,
          optimizedBytes: originalBytes,
          wasOptimized: false
        });
        return;
      }

      const img = new Image();
      img.onload = () => {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        const needsResize = Math.max(w, h) > maxDim;
        const needsCompress = originalBytes > 350 * 1024;

        if (!needsResize && !needsCompress) {
          resolve({
            base64: dataUrl.split(',')[1],
            mimeType,
            optimizedBytes: originalBytes,
            wasOptimized: false,
            width: w,
            height: h
          });
          return;
        }

        const scale = needsResize ? maxDim / Math.max(w, h) : 1;
        const targetW = Math.max(1, Math.round(w * scale));
        const targetH = Math.max(1, Math.round(h * scale));

        try {
          const canvas = document.createElement('canvas');
          canvas.width = targetW;
          canvas.height = targetH;
          const ctx = canvas.getContext('2d');
          // Latar putih untuk PNG transparan agar teks gelap tetap terbaca jelas
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, targetW, targetH);
          ctx.drawImage(img, 0, 0, targetW, targetH);

          const outDataUrl = canvas.toDataURL('image/jpeg', quality);
          const outB64 = outDataUrl.split(',')[1];
          const outBytes = Math.round((outB64.length * 3) / 4);

          if (outBytes < originalBytes) {
            resolve({
              base64: outB64,
              mimeType: 'image/jpeg',
              optimizedBytes: outBytes,
              wasOptimized: true,
              width: targetW,
              height: targetH
            });
          } else {
            resolve({
              base64: dataUrl.split(',')[1],
              mimeType,
              optimizedBytes: originalBytes,
              wasOptimized: false,
              width: w,
              height: h
            });
          }
        } catch {
          resolve({
            base64: dataUrl.split(',')[1],
            mimeType,
            optimizedBytes: originalBytes,
            wasOptimized: false
          });
        }
      };

      img.onerror = () => {
        resolve({
          base64: dataUrl.split(',')[1],
          mimeType,
          optimizedBytes: originalBytes,
          wasOptimized: false
        });
      };
      img.src = dataUrl;
    });
  }

  async function analyzeDocument(apiKey, fileMimeType, fileB64, options = {}) {
    const signal = options.signal || (options instanceof AbortSignal ? options : null);
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const payloadBytes = Math.round((String(fileB64 || '').length * 3) / 4);
    const perModelTimeoutMs =
      fileMimeType === 'application/pdf' ? PER_MODEL_PDF_TIMEOUT_MS : PER_MODEL_IMAGE_TIMEOUT_MS;

    const promptText = `Ekstrak struktur tabel relasional dari dokumen terlampir dan kembalikan HANYA JSON valid tanpa markdown.
Aturan:
1. "columns": daftar nama kolom bersih, konsisten, tanpa duplikasi/tumpang tindih.
2. "isSimulatedData": true jika dokumen hanya kamus data/skema (buatkan 3-4 baris dummy konsisten), false jika data riil.
3. "data": array 3-5 baris sampel; panjang tiap baris HARUS sama dengan panjang "columns".
4. "primaryKeys": kandidat Primary Key tabel 1NF (bisa komposit).
5. "fds": daftar Functional Dependencies logis [{"lhs":[...],"rhs":[...]}].
6. "suggestedTables3NF": saran penamaan semantik tabel 3NF [{"name":"Tabel_...","description":"...","columns":[...],"primaryKeys":[...],"foreignKeys":[...]}].

Format JSON:
{"columns":["..."],"isSimulatedData":false,"data":[["..."]],"primaryKeys":["..."],"fds":[{"lhs":["..."],"rhs":["..."]}],"suggestedTables3NF":[{"name":"Tabel_...","description":"...","columns":["..."],"primaryKeys":["..."],"foreignKeys":[]}]}`;

    const { text, model, attempts } = await callGemini(
      apiKey,
      [
        { text: promptText },
        { inline_data: { mime_type: fileMimeType, data: fileB64 } }
      ],
      {
        signal,
        perModelTimeoutMs,
        onProgress,
        mimeType: fileMimeType,
        payloadBytes,
        modelPreference: options.modelPreference || 'auto-fast',
        maxAttempts: 3
      }
    );

    let parsed;
    try {
      parsed = parseJsonFromText(text);
    } catch (err) {
      throw classifyRuntimeError(err, { attempts, mimeType: fileMimeType, payloadBytes });
    }

    if (!Array.isArray(parsed.columns) || !Array.isArray(parsed.data) || parsed.columns.length === 0) {
      throw new GeminiAnalysisError({
        code: 'NO_TABLE_FOUND',
        title: 'Struktur Tabel Tidak Terdeteksi pada Dokumen',
        message: 'AI berhasil membaca dokumen, tetapi tidak menemukan struktur kolom atau atribut tabel yang jelas.',
        suggestion: 'Pastikan foto tidak buram/terpotong dan memuat nota, formulir, tabel, atau kamus data. Atau gunakan tab CSV / Manual.',
        technicalDetails: `Model ${model} mengembalikan JSON tanpa columns/data valid.`,
        attempts,
        canRetry: true
      });
    }

    const columns = parsed.columns.map(c => String(c).trim()).filter(Boolean);
    const data = parsed.data
      .filter(Array.isArray)
      .map(row => columns.map((_, i) => (row[i] === undefined || row[i] === null ? '' : row[i])));

    return {
      columns,
      data,
      fds: sanitizeFDs(parsed.fds),
      primaryKeys: Array.isArray(parsed.primaryKeys) ? parsed.primaryKeys.filter(k => columns.includes(k)) : [],
      suggestedTables3NF: Array.isArray(parsed.suggestedTables3NF) ? parsed.suggestedTables3NF : [],
      isSimulatedData: Boolean(parsed.isSimulatedData),
      usedModel: model,
      attempts
    };
  }

  async function parseNarrativeToFDs(apiKey, columns, narrative, options = {}) {
    const signal = options instanceof AbortSignal ? options : options.signal || null;
    const promptText = `Kolom tabel: ${JSON.stringify(columns)}
Narasi aturan bisnis: "${narrative}"
Ekstrak Functional Dependencies ke JSON array murni tanpa markdown, pakai nama kolom persis:
[{"lhs":["AtributX"],"rhs":["AtributY"]}]`;

    const { text, attempts } = await callGemini(apiKey, [{ text: promptText }], {
      signal,
      perModelTimeoutMs: 25000,
      modelPreference: options.modelPreference || 'auto-fast',
      maxAttempts: 2
    });

    let extracted;
    try {
      extracted = parseJsonFromText(text);
    } catch (err) {
      throw classifyRuntimeError(err, { attempts });
    }
    if (!Array.isArray(extracted) && Array.isArray(extracted?.fds)) extracted = extracted.fds;
    if (!Array.isArray(extracted)) {
      throw new GeminiAnalysisError({
        code: 'INVALID_FD_JSON',
        title: 'Gagal Membaca Daftar FD dari AI',
        message: 'Respons AI bukan daftar Functional Dependencies yang valid.',
        suggestion: 'Coba tulis kalimat aturan bisnis lebih singkat dan sebutkan nama kolom secara eksplisit.',
        attempts,
        canRetry: true
      });
    }
    return sanitizeFDs(extracted);
  }

  return {
    GEMINI_BASE_URL,
    PREFERRED_MODELS,
    PREFERRED_FLASH_MODELS,
    PREFERRED_PRO_MODELS,
    ANALYZE_TIMEOUT_MS,
    GeminiAnalysisError,
    classifyHttpError,
    classifyRuntimeError,
    sortAndFilterModels,
    listAvailableModels,
    orderCandidatesByPreference,
    buildGenerationConfig,
    resetResolvedModel,
    testApiKeyConnection,
    callGemini,
    optimizeImageDataUrl,
    analyzeDocument,
    parseNarrativeToFDs,
    parseJsonFromText,
    sanitizeFDs,
    extractGeminiText
  };
});
