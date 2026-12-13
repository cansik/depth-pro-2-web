import type { Viewer } from './viewer.ts';
import type { SurfaceHit } from './surface-picking.ts';

type MeasurementMode = 'camera' | 'points';
type ScreenPoint = { x: number; y: number };

function element<T extends Element>(id: string) {
  return document.querySelector<T>(`#${id}`)!;
}

const distanceFormat = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 4 });

export class MeasurementTool {
  private readonly trigger = element<HTMLButtonElement>('measure');
  private readonly panel = element<HTMLElement>('measurement');
  private readonly overlay = element<SVGSVGElement>('measurement-overlay');
  private readonly firstMark = element<SVGGElement>('measurement-first');
  private readonly secondMark = element<SVGGElement>('measurement-second');
  private readonly line = element<SVGLineElement>('measurement-line');
  private readonly cameraMode = element<HTMLButtonElement>('measure-camera');
  private readonly pointsMode = element<HTMLButtonElement>('measure-points');
  private readonly undoButton = element<HTMLButtonElement>('undo-measurement');
  private readonly clearButton = element<HTMLButtonElement>('clear-measurement');
  private readonly result = element<HTMLOutputElement>('measurement-result');
  private mode: MeasurementMode = 'points';
  private first?: SurfaceHit;
  private second?: SurfaceHit;
  private press?: { id: number; x: number; y: number };

  constructor(private readonly viewer: Viewer, private readonly canvas: HTMLCanvasElement,
    private readonly viewport: HTMLElement, onOpen: () => void) {
    this.trigger.addEventListener('click', () => {
      if (!this.panel.hidden) {
        this.close();
        return;
      }
      onOpen();
      if ((this.first && !viewer.includesMark(this.first)) || (this.second && !viewer.includesMark(this.second))) {
        this.reset();
      }
      this.panel.hidden = false;
      this.overlay.removeAttribute('hidden');
      this.trigger.setAttribute('aria-pressed', 'true');
      this.canvas.setAttribute('aria-keyshortcuts', 'Enter Space');
      this.viewport.classList.add('measuring');
      this.update();
      this.canvas.focus({ preventScroll: true });
    });
    this.cameraMode.addEventListener('click', () => this.setMode('camera'));
    this.pointsMode.addEventListener('click', () => this.setMode('points'));
    element('close-measurement').addEventListener('click', () => {
      this.close();
      this.trigger.focus({ preventScroll: true });
    });
    this.undoButton.addEventListener('click', () => {
      this.second = undefined;
      this.update();
      this.canvas.focus({ preventScroll: true });
    });
    this.clearButton.addEventListener('click', () => {
      this.reset();
      this.canvas.focus({ preventScroll: true });
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !this.panel.hidden && !document.querySelector('dialog[open]')) {
        this.close();
        this.trigger.focus({ preventScroll: true });
      }
    });
    canvas.addEventListener('keydown', (event) => {
      if (this.panel.hidden || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault();
      if (event.repeat) return;
      const rect = canvas.getBoundingClientRect();
      this.pick(rect.left + rect.width / 2, rect.top + rect.height / 2, 12);
    });
    canvas.addEventListener('pointerdown', (event) => {
      this.press = !this.panel.hidden && event.isPrimary && event.button === 0
        ? { id: event.pointerId, x: event.clientX, y: event.clientY } : undefined;
    });
    canvas.addEventListener('pointermove', (event) => {
      if (this.press?.id === event.pointerId && this.moved(event)) this.press = undefined;
    });
    canvas.addEventListener('pointerup', (event) => {
      if (this.press?.id !== event.pointerId) return;
      const moved = this.moved(event);
      this.press = undefined;
      if (!moved && !this.panel.hidden) this.pick(event.clientX, event.clientY, event.pointerType === 'touch' ? 18 : 10);
    });
    canvas.addEventListener('pointercancel', () => { this.press = undefined; });
    viewer.addEventListener('viewrender', () => this.render());
  }

  showTrigger() {
    this.trigger.hidden = false;
  }

  close() {
    if (this.panel.hidden) return;
    this.panel.hidden = true;
    this.overlay.setAttribute('hidden', '');
    this.trigger.setAttribute('aria-pressed', 'false');
    this.canvas.removeAttribute('aria-keyshortcuts');
    this.viewport.classList.remove('measuring');
    this.press = undefined;
  }

  reset() {
    this.first = undefined;
    this.second = undefined;
    this.update();
  }

  private setMode(mode: MeasurementMode) {
    if (this.mode === mode) return;
    this.mode = mode;
    this.cameraMode.setAttribute('aria-pressed', String(mode === 'camera'));
    this.pointsMode.setAttribute('aria-pressed', String(mode === 'points'));
    this.reset();
  }

  private moved(event: PointerEvent) {
    const { x, y } = this.press!;
    return Math.hypot(event.clientX - x, event.clientY - y) > 5;
  }

  private pick(x: number, y: number, radius: number) {
    const hit = this.viewer.pickSurface(x, y, radius);
    if (!hit) {
      if (!this.first) this.result.textContent = 'Pick a point on the photo.';
      return;
    }
    if (this.mode === 'points' && this.first && !this.second) this.second = hit;
    else {
      this.first = hit;
      this.second = undefined;
    }
    this.update();
  }

  private update() {
    this.undoButton.hidden = !this.second;
    this.clearButton.disabled = !this.first;
    if (this.first && (this.mode === 'camera' || this.second)) {
      const distance = distanceFormat.format(this.viewer.measure(this.first, this.second));
      this.result.textContent = this.mode === 'camera' ? `≈ ${distance} m from camera`
        : `≈ ${distance} m`;
    } else {
      this.result.textContent = this.mode === 'camera' ? 'Pick a point on the scene.'
        : this.first ? 'Pick the second point.' : 'Pick the first point.';
    }
    this.render();
  }

  private render() {
    if (this.panel.hidden) return;
    const first = this.first ? this.viewer.projectMark(this.first) : null;
    const second = this.first && (this.mode === 'camera' || this.second) ? this.viewer.projectMark(this.second) : null;
    this.place(this.firstMark, first, 'A');
    this.place(this.secondMark, second, this.mode === 'camera' ? 'C' : 'B');
    this.line.toggleAttribute('hidden', !first || !second);
    if (first && second) {
      this.line.setAttribute('x1', String(first.x));
      this.line.setAttribute('y1', String(first.y));
      this.line.setAttribute('x2', String(second.x));
      this.line.setAttribute('y2', String(second.y));
    }
  }

  private place(marker: SVGGElement, point: ScreenPoint | null, label: string) {
    marker.toggleAttribute('hidden', !point);
    if (!point) return;
    marker.setAttribute('transform', `translate(${point.x} ${point.y})`);
    marker.querySelector('text')!.textContent = label;
  }
}
