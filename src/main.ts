import { FFmpeg } from '@ffmpeg/ffmpeg';
import './style.css';

type ResultFile = {
  name: string;
  blob: Blob;
  size: number;
  duration: number;
};

type ShareNavigator = Navigator & {
  canShare?: (data: ShareData) => boolean;
  share?: (data: ShareData) => Promise<void>;
};

const $ = <T extends HTMLElement>(selector: string): T => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Не найден элемент интерфейса: ${selector}`);
  return element;
};

const fileInput = $<HTMLInputElement>('#fileInput');
const dropzone = $('#dropzone');
const selectedVideo = $('#selectedVideo');
const sourcePreview = $<HTMLVideoElement>('#sourcePreview');
const fileName = $('#fileName');
const fileMeta = $('#fileMeta');
const removeFileButton = $('#removeFileButton');
const changeFileButton = $('#changeFileButton');
const processButton = $<HTMLButtonElement>('#processButton');
const progressPanel = $('#progressPanel');
const progressTitle = $('#progressTitle');
const progressMessage = $('#progressMessage');
const progressPercent = $('#progressPercent');
const progressFill = $('#progressFill');
const progressDetail = $('#progressDetail');
const cancelButton = $('#cancelButton');
const resultsPanel = $('#resultsPanel');
const resultsCopy = $('#resultsCopy');
const resultList = $('#resultList');
const newVideoButton = $('#newVideoButton');
const toast = $('#toast');
const installButton = $<HTMLButtonElement>('#installButton');

const CORE_BASE_URL = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm';
const CORE_CACHE_NAME = 'mystatus-ffmpeg-core-v1';
const MAX_RECOMMENDED_FILE_SIZE = 250 * 1_000_000;

let currentFile: File | null = null;
let sourceObjectUrl: string | null = null;
let ffmpeg: FFmpeg | null = null;
let isProcessing = false;
let wasCancelled = false;
let toastTimer: number | undefined;
let installPrompt: Event | null = null;
let resultFiles: ResultFile[] = [];
let activeProgress = 0;
let encodingPass: 1 | 2 = 1;
let encodingPartIndex = 0;
let encodingPartCount = 1;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1_000_000) return `${(bytes / 1_000).toFixed(0)} КБ`;
  if (bytes < 1_000_000_000) return `${(bytes / 1_000_000).toFixed(1)} МБ`;
  return `${(bytes / 1_000_000_000).toFixed(2)} ГБ`;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'длительность неизвестна';
  const whole = Math.round(seconds);
  const minutes = Math.floor(whole / 60);
  const remainder = whole % 60;
  return minutes > 0 ? `${minutes}:${String(remainder).padStart(2, '0')}` : `${remainder} сек`;
}

function safeExtension(name: string): string {
  const extension = name.split('.').pop()?.toLowerCase().replace(/[^a-z0-9]/g, '') ?? '';
  return extension && extension.length <= 6 ? extension : 'mp4';
}

function showToast(message: string): void {
  toast.textContent = message;
  toast.classList.add('is-visible');
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 3300);
}

function setProgress(value: number, message?: string, detail?: string): void {
  activeProgress = Math.max(activeProgress, Math.min(100, Math.max(0, value)));
  const rounded = Math.round(activeProgress);
  progressFill.style.width = `${rounded}%`;
  progressPercent.textContent = `${rounded}%`;
  if (message) progressMessage.textContent = message;
  if (detail) progressDetail.textContent = detail;
}

function openFilePicker(): void {
  if (isProcessing) return;
  fileInput.click();
}

function clearObjectUrl(): void {
  if (sourceObjectUrl) {
    URL.revokeObjectURL(sourceObjectUrl);
    sourceObjectUrl = null;
  }
}

function hideResults(): void {
  resultsPanel.setAttribute('hidden', '');
  resultList.replaceChildren();
  resultFiles = [];
}

function selectFile(file: File | undefined): void {
  if (!file) return;
  if (!file.type.startsWith('video/') && !/\.(mp4|mov|m4v|3gp|webm|mkv)$/i.test(file.name)) {
    showToast('Похоже, это не видеофайл. Выбери видео в формате MP4, MOV или другом поддерживаемом формате.');
    return;
  }

  clearObjectUrl();
  hideResults();
  currentFile = file;
  sourceObjectUrl = URL.createObjectURL(file);
  sourcePreview.src = sourceObjectUrl;
  sourcePreview.load();
  fileName.textContent = file.name;
  fileMeta.textContent = `${formatBytes(file.size)} · читаем параметры видео…`;
  dropzone.setAttribute('hidden', '');
  selectedVideo.removeAttribute('hidden');
  progressPanel.setAttribute('hidden', '');
  processButton.disabled = false;

  sourcePreview.onloadedmetadata = () => {
    if (!currentFile || currentFile !== file) return;
    const width = sourcePreview.videoWidth;
    const height = sourcePreview.videoHeight;
    const duration = formatDuration(sourcePreview.duration);
    const dimensions = width && height ? `${width} × ${height}` : 'размер неизвестен';
    fileMeta.textContent = `${formatBytes(file.size)} · ${dimensions} · ${duration}`;
    if (file.size > MAX_RECOMMENDED_FILE_SIZE) {
      showToast('Файл большой. На телефоне обработка может занять больше времени или потребовать много памяти.');
    }
  };
  sourcePreview.onerror = () => {
    fileMeta.textContent = `${formatBytes(file.size)} · предпросмотр недоступен`;
  };
}

function removeSelectedFile(): void {
  if (isProcessing) return;
  currentFile = null;
  clearObjectUrl();
  sourcePreview.removeAttribute('src');
  sourcePreview.load();
  selectedVideo.setAttribute('hidden', '');
  dropzone.removeAttribute('hidden');
  processButton.disabled = true;
  hideResults();
}

function showProgress(): void {
  cancelButton.textContent = 'Отменить обработку';
  cancelButton.onclick = null;
  progressFill.classList.remove('is-error');
  progressPanel.removeAttribute('hidden');
  progressTitle.textContent = 'Готовим видео';
  progressMessage.textContent = 'Подготавливаем обработчик…';
  progressDetail.textContent = 'Не закрывай вкладку';
  progressFill.style.width = '0%';
  progressPercent.textContent = '0%';
  activeProgress = 0;
  resultsPanel.setAttribute('hidden', '');
  processButton.disabled = true;
  removeFileButton.setAttribute('disabled', '');
  changeFileButton.setAttribute('disabled', '');
  window.setTimeout(() => progressPanel.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
}

function hideProgress(): void {
  progressPanel.setAttribute('hidden', '');
  processButton.disabled = !currentFile;
  removeFileButton.removeAttribute('disabled');
  changeFileButton.removeAttribute('disabled');
}

async function getCachedBlobUrl(url: string, mimeType: string): Promise<string> {
  let response: Response | undefined;

  if ('caches' in window) {
    try {
      const cache = await caches.open(CORE_CACHE_NAME);
      response = (await cache.match(url)) ?? undefined;
      if (!response) {
        const networkResponse = await fetch(url, { mode: 'cors' });
        if (!networkResponse.ok) throw new Error(`Не удалось загрузить файл движка (${networkResponse.status}).`);
        response = networkResponse.clone();
        try {
          await cache.put(url, networkResponse.clone());
        } catch {
          // Кэш — дополнительная возможность. Если места нет, используем загруженный файл.
        }
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('Не удалось загрузить')) throw error;
      response = undefined;
    }
  }

  if (!response) {
    response = await fetch(url, { mode: 'cors' });
  }
  if (!response.ok) throw new Error(`Не удалось загрузить движок обработки (${response.status}).`);
  const data = await response.arrayBuffer();
  return URL.createObjectURL(new Blob([data], { type: mimeType }));
}

async function ensureFFmpegLoaded(): Promise<FFmpeg> {
  if (ffmpeg?.loaded) return ffmpeg;

  const engine = new FFmpeg();
  engine.on('progress', ({ progress }) => {
    if (!isProcessing || !Number.isFinite(progress)) return;
    const normalized = Math.min(1, Math.max(0, progress));
    const passProgress = encodingPass === 1 ? normalized * 0.48 : 0.48 + normalized * 0.48;
    const overallProgress = (encodingPartIndex + passProgress) / Math.max(1, encodingPartCount);
    const value = 34 + overallProgress * 61;
    const stage = encodingPass === 1 ? 'проход 1/2: анализ' : 'проход 2/2: экспорт';
    setProgress(value, `Часть ${encodingPartIndex + 1}/${encodingPartCount} · ${stage}…`, 'Обработка выполняется на этом устройстве');
  });
  engine.on('log', ({ message }) => {
    if (!isProcessing) return;
    if (/frame=/.test(message)) {
      const stage = encodingPass === 1 ? 'проход 1/2: анализ' : 'проход 2/2: экспорт';
      setProgress(activeProgress, `Часть ${encodingPartIndex + 1}/${encodingPartCount} · ${stage}…`, 'Не закрывай вкладку и не блокируй экран');
    }
  });

  setProgress(8, 'Загружаем движок обработки…', 'При первом запуске скачивается около 30 МБ');
  const [coreURL, wasmURL] = await Promise.all([
    getCachedBlobUrl(`${CORE_BASE_URL}/ffmpeg-core.js`, 'text/javascript'),
    getCachedBlobUrl(`${CORE_BASE_URL}/ffmpeg-core.wasm`, 'application/wasm'),
  ]);

  try {
    await engine.load({ coreURL, wasmURL });
  } catch (error) {
    URL.revokeObjectURL(coreURL);
    URL.revokeObjectURL(wasmURL);
    throw error;
  }

  // URLs are kept alive while the engine is running; FFmpeg may request the WASM module asynchronously.
  ffmpeg = engine;
  setProgress(24, 'Движок готов. Начинаем обработку…', 'Видео не покидает браузер');
  return engine;
}

function buildFilter(maxSide: number, fps: number): string {
  // Ограничиваем длинную сторону и не увеличиваем исходники с низким разрешением.
  const scale = `scale=w='if(gte(iw,ih),min(${maxSide},iw),-2)':h='if(gte(iw,ih),-2,min(${maxSide},ih))':flags=lanczos`;
  return `${scale},fps=${fps},setsar=1`;
}

function calculateVideoBitrateKbps(targetSizeMB: number, durationSeconds: number, audioBitrateKbps = 128): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new Error('Не удалось определить длительность видео. Попробуй файл MP4 или MOV.');
  }

  // Оставляем 6% бюджета на контейнер MP4, индексы и небольшие колебания кодирования.
  const usableBytes = targetSizeMB * 1_000_000 * 0.94;
  const totalKbps = (usableBytes * 8) / durationSeconds / 1000;
  const videoKbps = Math.floor(totalKbps - audioBitrateKbps);
  if (!Number.isFinite(videoKbps) || videoKbps < 180) {
    throw new Error('Для такой длительности выбран слишком маленький размер. Увеличь целевой размер или раздели видео на более короткие части.');
  }
  return Math.min(20_000, videoKbps);
}

function formatFFmpegSeconds(seconds: number): string {
  return Math.max(0, seconds).toFixed(3).replace(/\.?0+$/, '');
}

function buildPassOneArgs(
  inputName: string,
  startSeconds: number,
  durationSeconds: number,
  maxSide: number,
  fps: number,
  videoBitrateKbps: number,
  passLogPrefix: string,
): string[] {
  return [
    '-hide_banner',
    '-y',
    '-ss', formatFFmpegSeconds(startSeconds),
    '-i', inputName,
    '-t', formatFFmpegSeconds(durationSeconds),
    '-map', '0:v:0',
    '-an',
    '-sn',
    '-dn',
    '-vf', buildFilter(maxSide, fps),
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-b:v', `${videoBitrateKbps}k`,
    '-profile:v', 'high',
    '-pix_fmt', 'yuv420p',
    '-pass', '1',
    '-passlogfile', passLogPrefix,
    '-f', 'null',
    '/dev/null',
  ];
}

function buildPassTwoArgs(
  inputName: string,
  outputName: string,
  startSeconds: number,
  durationSeconds: number,
  maxSide: number,
  fps: number,
  videoBitrateKbps: number,
  passLogPrefix: string,
): string[] {
  return [
    '-hide_banner',
    '-y',
    '-ss', formatFFmpegSeconds(startSeconds),
    '-i', inputName,
    '-t', formatFFmpegSeconds(durationSeconds),
    '-map', '0:v:0',
    '-map', '0:a?',
    '-sn',
    '-dn',
    '-vf', buildFilter(maxSide, fps),
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-b:v', `${videoBitrateKbps}k`,
    '-profile:v', 'high',
    '-pix_fmt', 'yuv420p',
    '-pass', '2',
    '-passlogfile', passLogPrefix,
    '-c:a', 'aac',
    '-b:a', '128k',
    '-ar', '48000',
    '-ac', '2',
    '-max_muxing_queue_size', '2048',
    '-movflags', '+faststart',
    outputName,
  ];
}

function createResultCard(result: ResultFile, index: number, total: number): HTMLElement {
  const card = document.createElement('article');
  card.className = 'result-item';

  const number = document.createElement('span');
  number.className = 'result-number';
  number.textContent = String(index + 1).padStart(2, '0');

  const copy = document.createElement('div');
  copy.className = 'result-file-copy';
  const name = document.createElement('strong');
  name.textContent = total > 1 ? `Часть ${index + 1} из ${total}` : 'Готовое видео';
  const meta = document.createElement('span');
  meta.textContent = `${formatBytes(result.size)} · ${formatDuration(result.duration)} · MP4`;
  copy.append(name, meta);

  const actions = document.createElement('div');
  actions.className = 'result-actions';

  const share = document.createElement('button');
  share.className = 'result-share-button';
  share.type = 'button';
  share.innerHTML = '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 13V3m0 0L6.5 6.5M10 3l3.5 3.5M4 10.5v4A2.5 2.5 0 0 0 6.5 17h7a2.5 2.5 0 0 0 2.5-2.5v-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Поделиться</span>';
  share.addEventListener('click', () => void shareResult(result));

  const download = document.createElement('button');
  download.className = 'result-download-button';
  download.type = 'button';
  download.setAttribute('aria-label', `Скачать ${result.name}`);
  download.innerHTML = '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 3v9m0 0 3.5-3.5M10 12 6.5 8.5M4 14v2a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  download.addEventListener('click', () => downloadResult(result));

  actions.append(share, download);
  card.append(number, copy, actions);
  return card;
}

function renderResults(files: ResultFile[], segmentSeconds: number, originalDuration: number, targetSizeMB: number): void {
  resultList.replaceChildren();
  const total = files.length;
  files.forEach((file, index) => {
    const duration = segmentSeconds > 0
      ? Math.min(segmentSeconds, Math.max(0, originalDuration - index * segmentSeconds))
      : originalDuration;
    const result = { ...file, duration };
    resultFiles.push(result);
    resultList.append(createResultCard(result, index, total));
  });
  resultsCopy.textContent = total > 1
    ? `Готово ${total} частей. Ориентир — до ${targetSizeMB} МБ на часть; фактический размер указан у каждого файла. Публикуй их по порядку.`
    : `Видео подготовлено. Ориентир — до ${targetSizeMB} МБ; фактический размер указан ниже. Сохрани файл или отправь его через меню «Поделиться».`;
  resultsPanel.removeAttribute('hidden');
  window.setTimeout(() => resultsPanel.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100);
}

function downloadResult(result: ResultFile): void {
  const url = URL.createObjectURL(result.blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = result.name;
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function shareResult(result: ResultFile): Promise<void> {
  const file = new File([result.blob], result.name, { type: 'video/mp4', lastModified: Date.now() });
  const shareNavigator = navigator as ShareNavigator;
  if (shareNavigator.share && shareNavigator.canShare?.({ files: [file] })) {
    try {
      await shareNavigator.share({ files: [file], title: 'Видео для статуса WhatsApp' });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      showToast('Не удалось открыть меню отправки. Можно скачать файл кнопкой рядом.');
    }
  } else {
    downloadResult(result);
    showToast('Файл скачан. Открой его и выбери WhatsApp в меню «Поделиться».');
  }
}

async function processVideo(): Promise<void> {
  if (!currentFile || isProcessing) return;
  const sourceFile = currentFile;
  const originalDuration = Number.isFinite(sourcePreview.duration) ? sourcePreview.duration : 0;
  const maxSide = Number($<HTMLSelectElement>('#resolutionSelect').value);
  const fps = Number($<HTMLSelectElement>('#fpsSelect').value);
  const targetSizeMB = Number(document.querySelector<HTMLInputElement>('input[name="targetSize"]:checked')?.value ?? 15);
  const segmentSeconds = Number($<HTMLSelectElement>('#segmentSelect').value);
  const inputExtension = safeExtension(sourceFile.name);
  const inputName = `source.${inputExtension}`;

  isProcessing = true;
  wasCancelled = false;
  encodingPass = 1;
  encodingPartIndex = 0;
  encodingPartCount = 1;
  resultFiles = [];
  hideResults();
  showProgress();

  let engine: FFmpeg | null = null;
  try {
    engine = await ensureFFmpegLoaded();
    if (wasCancelled) return;

    setProgress(27, 'Загружаем исходное видео в память…', `${formatBytes(sourceFile.size)} · только на этом устройстве`);
    const bytes = new Uint8Array(await sourceFile.arrayBuffer());
    await engine.writeFile(inputName, bytes);
    setProgress(33, 'Видео загружено. Подбираем параметры кодирования…', 'Исходный файл не изменяется');

    if (originalDuration <= 0) {
      throw new Error('Не удалось определить длительность исходного видео. Попробуй другой файл.');
    }
    const rawPartCount = segmentSeconds > 0 ? Math.ceil(originalDuration / segmentSeconds) : 1;
    const lastRemainder = segmentSeconds > 0 ? originalDuration % segmentSeconds : 0;
    // Avoid creating a nearly empty trailing file due to tiny container-duration rounding.
    const partCount = segmentSeconds > 0 && rawPartCount > 1 && lastRemainder > 0 && lastRemainder < 0.5
      ? rawPartCount - 1
      : rawPartCount;
    encodingPartCount = partCount;
    const outputNames: string[] = [];

    // Clean stale output and pass-log files left by an interrupted earlier attempt.
    const existingEntries = await engine.listDir('/');
    for (const entry of existingEntries) {
      if (!entry.isDir && (/^status_(?:\d{3}|ready)\.mp4$/.test(entry.name) || entry.name.startsWith('mystatus-pass-'))) {
        try { await engine.deleteFile(entry.name); } catch { /* Continue with remaining temporary files. */ }
      }
    }

    for (let partIndex = 0; partIndex < partCount; partIndex += 1) {
      if (wasCancelled) return;
      encodingPartIndex = partIndex;
      const startSeconds = segmentSeconds > 0 ? partIndex * segmentSeconds : 0;
      const partDuration = segmentSeconds > 0
        ? Math.min(segmentSeconds, Math.max(0, originalDuration - startSeconds))
        : originalDuration;
      if (partDuration <= 0) continue;

      const videoBitrateKbps = calculateVideoBitrateKbps(targetSizeMB, partDuration);
      const passLogPrefix = `mystatus-pass-${String(partIndex + 1).padStart(3, '0')}`;
      const outputName = segmentSeconds > 0
        ? `status_${String(partIndex + 1).padStart(3, '0')}.mp4`
        : 'status_ready.mp4';

      encodingPass = 1;
      setProgress(
        34 + (partIndex / partCount) * 61,
        `Часть ${partIndex + 1}/${partCount} · проход 1/2…`,
        `Целевой размер: ${targetSizeMB} МБ · видеобитрейт: ${videoBitrateKbps} кбит/с`,
      );
      const firstPassCode = await engine.exec(buildPassOneArgs(
        inputName, startSeconds, partDuration, maxSide, fps, videoBitrateKbps, passLogPrefix,
      ));
      if (wasCancelled) return;
      if (firstPassCode !== 0) {
        throw new Error(`Не удалось проанализировать часть ${partIndex + 1}. Попробуй другой файл или уменьши разрешение.`);
      }

      encodingPass = 2;
      const secondPassCode = await engine.exec(buildPassTwoArgs(
        inputName, outputName, startSeconds, partDuration, maxSide, fps, videoBitrateKbps, passLogPrefix,
      ));
      if (wasCancelled) return;
      if (secondPassCode !== 0) {
        throw new Error(`Не удалось экспортировать часть ${partIndex + 1}. Попробуй другой файл или уменьши разрешение.`);
      }
      outputNames.push(outputName);
      try { await engine.deleteFile(`${passLogPrefix}-0.log`); } catch { /* Pass log may already be cleaned by FFmpeg. */ }
      try { await engine.deleteFile(`${passLogPrefix}-0.log.mbtree`); } catch { /* Optional x264 stats file. */ }
    }

    setProgress(96, 'Проверяем готовые файлы…', 'Сверяем фактический размер каждого MP4');

    if (outputNames.length === 0) {
      throw new Error('FFmpeg завершил обработку, но выходной MP4 не найден. Попробуй другой исходный файл.');
    }

    const files: ResultFile[] = [];
    for (const [index, name] of outputNames.entries()) {
      const data = await engine.readFile(name);
      if (typeof data === 'string') throw new Error(`Не удалось прочитать ${name}.`);
      const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
      const blob = new Blob([buffer], { type: 'video/mp4' });
      const suffix = outputNames.length > 1 ? `_часть_${String(index + 1).padStart(2, '0')}` : '';
      const baseName = sourceFile.name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 48) || 'video';
      files.push({ name: `${baseName}${suffix}_MyStatus.mp4`, blob, size: blob.size, duration: 0 });
    }

    try { await engine.deleteFile(inputName); } catch { /* Удаление временного файла — необязательная очистка. */ }
    for (const name of outputNames) {
      try { await engine.deleteFile(name); } catch { /* Продолжаем очистку остальных частей. */ }
    }

    resultFiles = [];
    renderResults(files, segmentSeconds, originalDuration, targetSizeMB);
    const targetBytes = targetSizeMB * 1_000_000;
    if (files.some((file) => file.size > targetBytes * 1.04)) {
      showToast(`Некоторые файлы больше ориентира ${targetSizeMB} МБ. Уменьши целевой размер или разрешение и повтори экспорт.`);
    }
    setProgress(100, 'Готово!', 'Файлы готовы к сохранению или отправке');
    window.setTimeout(hideProgress, 420);
  } catch (error) {
    if (wasCancelled) return;
    console.error('MyStatus HD processing error:', error);
    const detail = error instanceof Error ? error.message : 'Неизвестная ошибка обработки.';
    progressTitle.textContent = 'Не получилось обработать видео';
    progressMessage.textContent = 'Попробуй ещё раз или выбери другой исходный файл.';
    progressDetail.textContent = detail.length > 120 ? `${detail.slice(0, 117)}…` : detail;
    progressFill.style.width = `${Math.max(activeProgress, 12)}%`;
    progressFill.classList.add('is-error');
    showToast('Обработка не завершилась. Подробность показана в блоке обработки.');
  } finally {
    isProcessing = false;
    processButton.disabled = !currentFile;
    removeFileButton.removeAttribute('disabled');
    changeFileButton.removeAttribute('disabled');
    cancelButton.textContent = 'Закрыть';
    cancelButton.onclick = () => hideProgress();
  }
}

function cancelProcessing(): void {
  if (!isProcessing) {
    hideProgress();
    return;
  }
  wasCancelled = true;
  try {
    ffmpeg?.terminate();
  } catch {
    // Worker could already be shutting down.
  }
  ffmpeg = null;
  progressTitle.textContent = 'Останавливаем обработку…';
  progressMessage.textContent = 'Можно изменить настройки и попробовать снова.';
  progressDetail.textContent = 'Временные файлы останутся только в памяти этой вкладки.';
  progressFill.classList.remove('is-error');
  processButton.disabled = true;
  cancelButton.textContent = 'Останавливаем…';
  showToast('Останавливаем обработку…');
}

function startNewVideo(): void {
  hideProgress();
  removeSelectedFile();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  openFilePicker();
}

// File selection and drag & drop.
dropzone.addEventListener('click', openFilePicker);
dropzone.addEventListener('keydown', (event: Event) => {
  const keyboardEvent = event as KeyboardEvent;
  if (keyboardEvent.key === 'Enter' || keyboardEvent.key === ' ') {
    keyboardEvent.preventDefault();
    openFilePicker();
  }
});
fileInput.addEventListener('change', () => {
  selectFile(fileInput.files?.[0]);
  fileInput.value = '';
});
for (const eventName of ['dragenter', 'dragover']) {
  dropzone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropzone.classList.add('is-dragover');
  });
}
for (const eventName of ['dragleave', 'drop']) {
  dropzone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropzone.classList.remove('is-dragover');
  });
}
dropzone.addEventListener('drop', (event) => {
  const dragEvent = event as DragEvent;
  selectFile(dragEvent.dataTransfer?.files?.[0]);
});
removeFileButton.addEventListener('click', removeSelectedFile);
changeFileButton.addEventListener('click', openFilePicker);
processButton.addEventListener('click', () => void processVideo());
cancelButton.addEventListener('click', cancelProcessing);
newVideoButton.addEventListener('click', startNewVideo);

// PWA installation: Chromium prompt, plus a clear iOS home-screen hint.
window.addEventListener('beforeinstallprompt', (event: Event) => {
  event.preventDefault();
  installPrompt = event;
  installButton.hidden = false;
});
installButton.addEventListener('click', async () => {
  const prompt = installPrompt as (Event & { prompt?: () => Promise<void>; userChoice?: Promise<{ outcome: string }> }) | null;
  if (prompt?.prompt) {
    await prompt.prompt();
    installPrompt = null;
    installButton.hidden = true;
  } else {
    showToast('На iPhone: нажми «Поделиться» в Safari → «На экран Домой».');
  }
});

// iOS Safari does not fire beforeinstallprompt, so show the manual install hint there.
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = window.matchMedia('(display-mode: standalone)').matches ||
  Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
if (isIOS && !isStandalone) installButton.hidden = false;

if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch((error: unknown) => {
      console.warn('Service worker registration failed:', error);
    });
  });
}

window.addEventListener('pagehide', () => {
  clearObjectUrl();
  if (ffmpeg?.loaded && isProcessing) {
    try { ffmpeg.terminate(); } catch { /* Ignore shutdown errors. */ }
  }
});
