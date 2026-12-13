import { DEFAULT_ADJUSTMENTS, depthAt, depthFraction, type Adjustments } from './adjustments.ts';
import { paletteGradient } from './depth-appearance.ts';
import type { RgbdManifest } from './rgbd.ts';
import type { Viewer, ViewMode } from './viewer.ts';

const numberFormat = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 });
const preciseFormat = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 6 });
const scientificFormat = new Intl.NumberFormat(undefined, { notation: 'scientific', maximumSignificantDigits: 3 });
const cameraFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

function sourceFov(size: number, center: number, focal: number) {
  return (Math.atan2(center + 0.5, focal) + Math.atan2(size - 0.5 - center, focal)) * 180 / Math.PI;
}

function element<ElementType extends HTMLElement>(id: string) {
  return document.querySelector<ElementType>(`#${id}`)!;
}

function formatDepth(depth: number) {
  const format = depth < 0.01 || depth >= 1_000_000 ? scientificFormat : numberFormat;
  return `${format.format(depth)} m`;
}

type RangeKey = 'pointSize' | 'depthStrength' | 'fov';
type ChoiceKey = 'colormap' | 'projection';

export class AdjustmentsPanel {
  private readonly trigger = element<HTMLButtonElement>('adjust');
  private readonly panel = element('adjustments');
  private readonly sliceField = element('depth-range-field');
  private readonly sliceValue = element<HTMLOutputElement>('depth-range-value');
  private readonly sliceNear = element<HTMLInputElement>('slice-near');
  private readonly sliceFar = element<HTMLInputElement>('slice-far');
  private readonly pointField = element('point-size-field');
  private readonly colormapField = element('colormap-field');
  private readonly fovField = element('fov-field');
  private readonly depthToggle = element('depth');
  private readonly legend = element('depth-legend');
  private readonly depthRamp = element('depth-ramp');
  private readonly near = element('depth-near');
  private readonly far = element('depth-far');
  private readonly resetButtons = this.panel.querySelectorAll<HTMLButtonElement>('[data-reset-adjustment]');
  private readonly ranges = {
    pointSize: element<HTMLInputElement>('point-size'),
    depthStrength: element<HTMLInputElement>('depth-strength'),
    fov: element<HTMLInputElement>('fov'),
  };
  private readonly readouts = {
    pointSize: element<HTMLOutputElement>('point-size-value'),
    depthStrength: element<HTMLOutputElement>('depth-strength-value'),
    fov: element<HTMLOutputElement>('fov-value'),
  };
  private readonly choices = this.panel.querySelectorAll<HTMLInputElement>('input[type="radio"]');

  constructor(private readonly viewer: Viewer) {
    this.trigger.addEventListener('click', () => this.setOpen(this.panel.hasAttribute('hidden')));
    element('close-adjustments').addEventListener('click', () => this.close());
    document.addEventListener('keydown', (event) => {
      const inDialog = event.target instanceof Element && event.target.closest('dialog');
      if (event.key === 'Escape' && !this.panel.hidden && !inDialog) this.close();
    });
    this.depthToggle.addEventListener('click', () => {
      const enable = viewer.adjustments.color !== 'depth';
      viewer.setAdjustment('color', enable ? 'depth' : 'rgb');
      if (enable && !this.panel.hidden) this.colormapField.scrollIntoView({ block: 'nearest' });
    });
    element('reset-all').addEventListener('click', () => viewer.resetAll());
    for (const section of this.panel.querySelectorAll('details')) {
      section.addEventListener('toggle', () => {
        if (section.open) section.scrollIntoView({ block: 'nearest' });
      });
    }
    for (const handle of [this.sliceNear, this.sliceFar]) {
      handle.addEventListener('input', () => this.changeSlice(handle));
    }
    for (const reset of this.resetButtons) {
      const key = reset.dataset.resetAdjustment as keyof Adjustments;
      reset.addEventListener('click', () => {
        const input = key === 'depthSlice' ? this.sliceNear
          : key in this.ranges ? this.ranges[key as RangeKey]
          : Array.from(this.choices).find((choice) => choice.name === key && choice.value === DEFAULT_ADJUSTMENTS[key]);
        input?.focus({ preventScroll: true });
        viewer.setAdjustment(key, DEFAULT_ADJUSTMENTS[key]);
      });
    }
    for (const key of Object.keys(this.ranges) as RangeKey[]) {
      const slider = this.ranges[key];
      slider.addEventListener('input', () => viewer.setAdjustment(key, slider.valueAsNumber));
    }
    for (const choice of this.choices) {
      choice.addEventListener('change', () => {
        const key = choice.name as ChoiceKey;
        viewer.setAdjustment(key, choice.value as Adjustments[ChoiceKey]);
      });
    }
    viewer.addEventListener('adjustmentschange', () => this.refresh());
  }

  showTrigger() {
    this.trigger.hidden = false;
  }

  setSourceCamera({ width, height, camera }: RgbdManifest) {
    const { fx, fy, cx, cy, focalLengthSource } = camera;
    const number = (value: number) => cameraFormat.format(value);
    element('source-focal-length').textContent = `${number(fx)} / ${number(fy)} px`;
    element('source-principal-point').textContent = `${number(cx)} / ${number(cy)} px`;
    element('source-field-of-view').textContent = `${number(sourceFov(width, cx, fx))}° / ${number(sourceFov(height, cy, fy))}°`;
    element('source-focal-length-method').textContent = focalLengthSource === 'estimated' ? 'Model estimate'
      : focalLengthSource === 'exif' ? 'EXIF' : 'Unspecified';
  }

  dismissForCanvas(canvas: HTMLCanvasElement) {
    if (this.panel.hidden) return;
    if (this.panel.contains(document.activeElement)) canvas.focus({ preventScroll: true });
    this.setOpen(false);
  }

  setMode(mode: ViewMode) {
    this.pointField.hidden = mode !== 'points';
  }

  private close() {
    this.setOpen(false);
    this.trigger.focus();
  }

  private setOpen(open: boolean) {
    this.panel.hidden = !open;
    this.trigger.setAttribute('aria-expanded', String(open));
  }

  private changeSlice(handle: HTMLInputElement) {
    const range = this.viewer.depthRange;
    if (!range) return;
    const { minDepth, maxDepth } = range;
    const steps = Number(handle.max);
    let start = this.sliceNear.valueAsNumber;
    let end = this.sliceFar.valueAsNumber;
    if (handle === this.sliceNear) start = Math.min(start, end - 1);
    else end = Math.max(end, start + 1);
    this.viewer.setAdjustment('depthSlice', start === 0 && end === steps ? null : {
      near: depthAt(start / steps, minDepth, maxDepth),
      far: depthAt(end / steps, minDepth, maxDepth),
    });
  }

  private updateSlice(min: number, max: number) {
    this.sliceField.hidden = Math.fround(max) <= Math.fround(min);
    if (this.sliceField.hidden) return;
    const slice = this.viewer.adjustments.depthSlice;
    const near = slice?.near ?? min;
    const far = slice?.far ?? max;
    const steps = Number(this.sliceNear.max);
    const start = Math.round(depthFraction(near, min, max) * steps);
    const end = Math.round(depthFraction(far, min, max) * steps);
    this.sliceNear.valueAsNumber = start;
    this.sliceFar.valueAsNumber = end;
    // A narrow slice can have two different limits that round to the same label.
    const precise = formatDepth(near) === formatDepth(far);
    const nearLabel = precise ? `${preciseFormat.format(near)} m` : formatDepth(near);
    const farLabel = precise ? `${preciseFormat.format(far)} m` : formatDepth(far);
    this.sliceNear.setAttribute('aria-valuetext', nearLabel);
    this.sliceFar.setAttribute('aria-valuetext', farLabel);
    this.sliceField.style.setProperty('--start', String(start / steps));
    this.sliceField.style.setProperty('--end', String(end / steps));
    this.sliceValue.value = `${nearLabel} – ${farLabel}`;
  }

  private updateRange(key: RangeKey, value: number, description: string) {
    const range = this.ranges[key];
    range.value = String(value);
    range.setAttribute('aria-valuetext', description);
    const progress = (range.valueAsNumber - Number(range.min)) / (Number(range.max) - Number(range.min));
    range.style.setProperty('--range-fill', `${progress * 100}%`);
    this.readouts[key].value = description;
  }

  private refresh() {
    const settings = this.viewer.adjustments;
    const depthRange = this.viewer.depthRange;
    if (depthRange) this.updateSlice(depthRange.minDepth, depthRange.maxDepth);
    for (const choice of this.choices) choice.checked = choice.value === settings[choice.name as ChoiceKey];
    this.fovField.hidden = settings.projection !== 'perspective';
    const depth = settings.color === 'depth';
    this.depthToggle.setAttribute('aria-pressed', String(depth));
    this.colormapField.hidden = !depth;
    this.legend.hidden = !depth || !depthRange;

    const size = this.viewer.effectivePointSize;
    const fov = this.viewer.effectiveFov;
    this.updateRange('pointSize', size, `${settings.pointSize === null ? 'Auto · ' : ''}${size.toFixed(2)} px`);
    this.updateRange('fov', fov, `${settings.fov === null ? 'Auto · ' : ''}${fov.toFixed(1)}°`);
    this.updateRange('depthStrength', settings.depthStrength, `${settings.depthStrength.toFixed(2)}×`);

    for (const reset of this.resetButtons) {
      const key = reset.dataset.resetAdjustment as keyof Adjustments;
      reset.disabled = settings[key] === DEFAULT_ADJUSTMENTS[key];
    }
    if (depth && depthRange) {
      this.depthRamp.style.backgroundImage = paletteGradient(settings.colormap);
      this.near.textContent = formatDepth(depthRange.minDepth);
      this.far.textContent = formatDepth(depthRange.maxDepth);
    }
  }
}
