import { Viewer, type ViewMode } from './viewer.ts';
import { isRgbdArchive } from './archive-file.ts';
import { AdjustmentsPanel } from './adjustments-panel.ts';
import { MeasurementTool } from './measurement-tool.ts';
import type { Dataset, ImportRequest, ImportResult } from './import.worker.ts';
import { PHOTO_QUALITY, type PhotoQuality } from './photo-quality.ts';
import type { PhotoRequest, PhotoResult } from './photo.worker.ts';
import './style.css';

const viewport = document.querySelector<HTMLElement>('#viewport')!;
const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
const input = document.querySelector<HTMLInputElement>('#file-input')!;
const open = document.querySelector<HTMLButtonElement>('#open')!;
const openEmpty = document.querySelector<HTMLButtonElement>('#open-empty')!;
const example = document.querySelector<HTMLButtonElement>('#example')!;
const retry = document.querySelector<HTMLButtonElement>('#retry')!;
const dismiss = document.querySelector<HTMLButtonElement>('#dismiss')!;
const empty = document.querySelector<HTMLElement>('#empty')!;
const status = document.querySelector<HTMLElement>('#status')!;
const statusMessage = document.querySelector<HTMLElement>('#status-message')!;
const statusPercent = document.querySelector<HTMLElement>('#status-percent')!;
const statusProgress = document.querySelector<HTMLProgressElement>('#status-progress')!;
const fileName = document.querySelector<HTMLElement>('#file-name')!;
const dimensions = document.querySelector<HTMLElement>('#dimensions')!;
const tools = document.querySelector<HTMLElement>('#tools')!;
const points = document.querySelector<HTMLButtonElement>('#points')!;
const mesh = document.querySelector<HTMLButtonElement>('#mesh')!;
const meshNote = document.querySelector<HTMLElement>('#mesh-note')!;
const reset = document.querySelector<HTMLButtonElement>('#reset')!;
const download = document.querySelector<HTMLAnchorElement>('#download')!;
const qualityDialog = document.querySelector<HTMLDialogElement>('#photo-quality')!;
const qualityFilename = document.querySelector<HTMLElement>('#photo-quality-filename')!;
const qualityTitle = document.querySelector<HTMLElement>('#photo-quality-title')!;
const generateDepth = document.querySelector<HTMLButtonElement>('#generate-depth')!;
const qualityInputs = Array.from(qualityDialog.querySelectorAll<HTMLInputElement>('input[name="quality"]'));
const reprocess = document.querySelector<HTMLButtonElement>('#reprocess')!;
const depthResolution = document.querySelector<HTMLElement>('#depth-resolution')!;

const about = document.querySelector<HTMLDialogElement>('#about')!;
document.querySelector('#open-about')!.addEventListener('click', () => about.showModal());

const privacyEmail = import.meta.env.VITE_PRIVACY_EMAIL?.trim();
if (privacyEmail) {
  const contact = document.querySelector<HTMLElement>('#privacy-contact')!;
  const link = contact.querySelector('a')!;
  link.textContent = privacyEmail;
  link.href = `mailto:${privacyEmail}`;
  contact.hidden = false;
}

const touch = matchMedia('(pointer: coarse)');
const defaultQuality: PhotoQuality = touch.matches ? 'fast' : 'normal';
let viewer: Viewer | undefined;
let adjustments: AdjustmentsPanel | undefined;
let measurement: MeasurementTool | undefined;
let currentImport: Worker | undefined;
let exampleRequest: AbortController | undefined;
let retryPhoto: File | undefined;
let pendingPhoto: File | undefined;
let currentScene: { archive: File; sourceFilename?: string; quality?: PhotoQuality } | undefined;
let dragDepth = 0;

for (const control of qualityInputs) {
  const quality = control.value as PhotoQuality;
  const limits = PHOTO_QUALITY[quality];
  const label = qualityDialog.querySelector<HTMLElement>(`[data-quality-limit="${quality}"]`)!;
  const edge = limits.maxEdge.toLocaleString();
  label.textContent = `Up to ${edge} px`;
  label.title = 'Maximum length of the longer side';
  control.checked = quality === defaultQuality;
}

function stopImport() {
  exampleRequest?.abort();
  exampleRequest = undefined;
  currentImport?.terminate();
  currentImport = undefined;
  reprocess.disabled = false;
}

function setStatus(message: string, state: 'loading' | 'error' | 'notice' = 'notice', fraction?: number) {
  status.dataset.state = state;
  status.hidden = message === '';
  empty.hidden = Boolean(currentScene) || !viewer || !status.hidden;
  dismiss.hidden = !viewer;
  const action = state === 'loading' ? 'Cancel' : 'Dismiss';
  if (dismiss.textContent !== action) dismiss.textContent = action;
  retry.hidden = state !== 'error' || !retryPhoto;
  if (state === 'notice') retryPhoto = undefined;
  if (statusMessage.textContent !== message) statusMessage.textContent = message;
  statusProgress.hidden = state !== 'loading';
  statusPercent.hidden = fraction === undefined;
  if (fraction === undefined) {
    statusProgress.removeAttribute('value');
  } else {
    statusProgress.value = fraction;
    statusPercent.textContent = `${Math.round(fraction * 100)}%`;
  }
}

dismiss.addEventListener('click', () => {
  stopImport();
  setStatus('');
  (currentScene ? open : openEmpty).focus();
});
retry.addEventListener('click', () => {
  if (!retryPhoto) return;
  const photo = retryPhoto;
  openQualityDialog(photo, qualityFilename.textContent || photo.name, isRgbdArchive(photo));
});

example.addEventListener('click', async () => {
  const request = new AbortController();
  exampleRequest = request;
  setStatus('Opening example…', 'loading');
  dismiss.focus({ preventScroll: true });
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}Lisbon.rgbd`, { signal: request.signal });
    if (!response.ok) throw new Error('Example unavailable');
    const archive = await response.blob();
    if (!request.signal.aborted) runImport(new File([archive], 'Lisbon.rgbd'));
  } catch {
    if (request.signal.aborted) return;
    stopImport();
    setStatus('Could not open the example. Check your connection and try again.', 'error');
  }
});

function chooseMode(mode: ViewMode) {
  viewer?.setMode(mode);
  adjustments?.setMode(mode);
  points.setAttribute('aria-pressed', String(mode === 'points'));
  mesh.setAttribute('aria-pressed', String(mode === 'mesh'));
}

function configureModes(hasMesh: boolean) {
  mesh.disabled = !hasMesh;
  meshNote.hidden = hasMesh;
  if (hasMesh) {
    mesh.removeAttribute('aria-describedby');
    mesh.removeAttribute('title');
  } else {
    meshNote.textContent = 'This photo has too few connected depth samples for a mesh.';
    mesh.setAttribute('aria-describedby', meshNote.id);
    mesh.title = meshNote.textContent;
  }
  chooseMode('points');
}

function showDataset(dataset: Dataset, file: File, quality?: PhotoQuality) {
  const { width, height } = dataset.manifest;
  const focusOpen = status.contains(document.activeElement);
  try {
    viewer!.setDataset(dataset);
  } catch {
    dataset.texture?.close();
    setStatus('The scene could not be displayed. Try a smaller photo or RGB-D file.', 'error');
    return;
  }
  if (download.href) URL.revokeObjectURL(download.href);
  download.href = URL.createObjectURL(file);
  download.download = file.name;
  download.hidden = false;
  currentScene = { archive: file, sourceFilename: dataset.manifest.sourceFilename, quality };
  measurement?.close();
  measurement?.reset();
  measurement?.showTrigger();
  const hasMesh = dataset.texture !== null;
  configureModes(hasMesh);
  open.hidden = false;
  adjustments?.setSourceCamera(dataset.manifest);
  adjustments?.showTrigger();
  tools.hidden = false;
  fileName.textContent = file.name;
  fileName.title = file.name;
  dimensions.textContent = `${width} × ${height}`;
  depthResolution.textContent = dimensions.textContent;
  dimensions.hidden = false;
  viewport.classList.add('has-scene');
  viewport.classList.remove('has-interacted');
  canvas.tabIndex = 0;
  if (focusOpen) open.focus({ preventScroll: true });
  setStatus(hasMesh ? '' : meshNote.textContent!);
}

function watchImport(worker: Worker, quality?: PhotoQuality) {
  currentImport = worker;
  const fail = (message: string) => {
    if (currentImport !== worker) return;
    stopImport();
    setStatus(message, 'error');
  };
  worker.addEventListener('error', () => {
    fail('The file processor stopped. Try opening the file again.');
  });
  worker.addEventListener('messageerror', () => {
    fail('The view data could not be loaded. Try opening the file again.');
  });
  worker.addEventListener('message', ({ data }: MessageEvent<ImportResult | PhotoResult>) => {
    if (currentImport !== worker) {
      if ('dataset' in data) data.dataset.texture?.close();
      return;
    }
    if ('progress' in data) {
      setStatus(data.progress.message, 'loading', data.progress.fraction);
      return;
    }
    stopImport();
    if ('error' in data) {
      if (!data.retryable) retryPhoto = undefined;
      setStatus(data.error, 'error');
      return;
    }
    if ('converted' in data) {
      runImport(data.converted, quality);
    } else {
      showDataset(data.dataset, data.file, quality);
    }
  });
}

function importFiles(files: FileList) {
  if (!viewer || !files.length) return;
  stopImport();
  if (files.length !== 1) {
    retryPhoto = undefined;
    setStatus('Choose one photo or Depth Pro 2 .rgbd file.', 'error');
    return;
  }
  const file = files[0];
  if (isRgbdArchive(file)) {
    pendingPhoto = undefined;
    if (qualityDialog.open) qualityDialog.close();
    runImport(file);
    return;
  }

  openQualityDialog(file, file.name, false);
}

function openQualityDialog(file: File, name: string, reprocessing: boolean) {
  measurement?.close();
  setStatus('');
  pendingPhoto = file;
  qualityFilename.textContent = name;
  qualityFilename.title = name;
  qualityTitle.textContent = reprocessing ? 'Reprocess photo' : 'Depth quality';
  generateDepth.textContent = reprocessing ? 'Reprocess' : 'Generate depth';
  if (reprocessing) {
    const quality = currentScene?.quality ?? defaultQuality;
    for (const control of qualityInputs) control.checked = control.value === quality;
  }
  if (!qualityDialog.open) {
    qualityDialog.returnValue = '';
    qualityDialog.showModal();
    qualityInputs.find((control) => control.checked)?.focus();
  }
}

qualityDialog.addEventListener('close', () => {
  const photo = pendingPhoto;
  pendingPhoto = undefined;
  const selection = qualityInputs.find((control) => control.checked);
  if (photo && selection && qualityDialog.returnValue === 'generate') {
    runImport(photo, selection.value as PhotoQuality);
  }
});
document.querySelector<HTMLButtonElement>('#cancel-photo-quality')!.addEventListener('click', () => qualityDialog.close());
reprocess.addEventListener('click', () => {
  if (!currentScene) return;
  const { archive, sourceFilename } = currentScene;
  openQualityDialog(archive, sourceFilename || archive.name, true);
});

function runImport(source: ImportRequest['source'], quality?: PhotoQuality) {
  if (!viewer) return;
  stopImport();
  if (source instanceof File) retryPhoto = quality ? source : undefined;
  adjustments?.dismissForCanvas(canvas);
  measurement?.close();
  setStatus(source instanceof File ? `Opening ${source.name}…` : 'Building 3D view…', 'loading');
  if (source instanceof File) dismiss.focus({ preventScroll: true });
  reprocess.disabled = true;
  try {
    if (source instanceof File && quality) {
      const worker = new Worker(new URL('./photo.worker.ts', import.meta.url), { type: 'module' });
      watchImport(worker, quality);
      worker.postMessage({ file: source, quality } satisfies PhotoRequest);
    } else {
      const worker = new Worker(new URL('./import.worker.ts', import.meta.url), { type: 'module' });
      watchImport(worker, quality);
      worker.postMessage({
        source,
        sampleBudget: touch.matches ? 100_000 : 500_000,
        maxTextureSize: Math.min(viewer.maxTextureSize, touch.matches ? 2048 : 4096),
      } satisfies ImportRequest, source instanceof File ? [] : [source.depth.buffer]);
    }
  } catch {
    stopImport();
    setStatus('The file processor could not start. Reload the viewer and try again.', 'error');
  }
}

function isFileDrag(event: DragEvent) {
  return event.dataTransfer?.types.includes('Files') ?? false;
}

function showDrop(active: boolean) {
  viewport.classList.toggle('dragging', active);
}

function onCanvasInteraction() {
  if (!viewport.classList.contains('has-scene')) return;
  viewport.classList.add('has-interacted');
}

viewport.addEventListener('dragenter', (event) => {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  dragDepth += 1;
  showDrop(Boolean(viewer));
});
viewport.addEventListener('dragover', (event) => {
  if (!isFileDrag(event) || !event.dataTransfer) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = viewer ? 'copy' : 'none';
});
viewport.addEventListener('dragleave', (event) => {
  if (!isFileDrag(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth || event.target === viewport) showDrop(false);
});
viewport.addEventListener('drop', (event) => {
  if (!isFileDrag(event) || !event.dataTransfer) return;
  event.preventDefault();
  dragDepth = 0;
  showDrop(false);
  importFiles(event.dataTransfer.files);
});

open.addEventListener('click', () => input.click());
openEmpty.addEventListener('click', () => input.click());
input.addEventListener('change', () => {
  if (input.files) importFiles(input.files);
  input.value = '';
});
points.addEventListener('click', () => chooseMode('points'));
mesh.addEventListener('click', () => chooseMode('mesh'));
reset.addEventListener('click', () => viewer?.reset());
canvas.addEventListener('pointerdown', onCanvasInteraction);
canvas.addEventListener('wheel', onCanvasInteraction, { passive: true });

try {
  viewer = new Viewer(canvas);
  adjustments = new AdjustmentsPanel(viewer);
  measurement = new MeasurementTool(viewer, canvas, viewport, () => adjustments?.dismissForCanvas(canvas));
  document.querySelector<HTMLButtonElement>('#adjust')!.addEventListener('click', () => measurement?.close());
  const contextLost = '3D view interrupted. Reload if it does not return.';
  canvas.addEventListener('webglcontextlost', () => setStatus(contextLost, 'error'));
  canvas.addEventListener('webglcontextrestored', () => {
    if (statusMessage.textContent === contextLost) setStatus('');
  });
} catch {
  setStatus('WebGL 2 is unavailable. Try a browser with hardware acceleration enabled.', 'error');
}
