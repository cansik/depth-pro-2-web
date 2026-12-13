import {
  BufferAttribute, BufferGeometry, DoubleSide, Mesh, MeshBasicMaterial, OrthographicCamera,
  PerspectiveCamera, Points, PointsMaterial, Scene, SRGBColorSpace, Texture, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  adjustedDepth, DEFAULT_ADJUSTMENTS, introDollyOffset, perspectiveDistance, perspectiveHeight, type Adjustments,
} from './adjustments.ts';
import { DepthAppearance } from './depth-appearance.ts';
import type { Dataset } from './import.worker.ts';
import { markPosition, pickCloud, pickMesh, transformSurface, type SurfaceHit } from './surface-picking.ts';

export type ViewMode = 'points' | 'mesh';

interface RenderedDataset {
  data: Dataset;
  points: Points<BufferGeometry, PointsMaterial>;
  mesh: Mesh<BufferGeometry, MeshBasicMaterial> | null;
  texture: Texture | null;
}

export class Viewer extends EventTarget {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly perspective = new PerspectiveCamera();
  private readonly orthographic = new OrthographicCamera();
  private readonly controls: OrbitControls<PerspectiveCamera | OrthographicCamera>;
  private readonly depthAppearance = new DepthAppearance();
  private current: RenderedDataset | null = null;
  private settings: Readonly<Adjustments> = DEFAULT_ADJUSTMENTS;
  private autoFov = 45;
  private autoPointSize = 1.25;
  private frame = 0;
  private resizePending = false;
  private intro?: { start?: number };
  private readonly reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  private pickPositions?: { data: Dataset; strength: number; positions: Float32Array };

  constructor(private readonly canvas: HTMLCanvasElement) {
    super();
    const context = canvas.getContext('webgl2', { antialias: true });
    if (!context) throw new Error('WebGL 2 is unavailable.');
    this.renderer = new WebGLRenderer({ canvas, context, antialias: true });
    this.renderer.setClearColor(0x090909);
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.controls = new OrbitControls<PerspectiveCamera | OrthographicCamera>(this.perspective, canvas);
    this.controls.enabled = false;
    this.controls.listenToKeyEvents(canvas);
    this.controls.addEventListener('start', () => { this.intro = undefined; });
    this.controls.addEventListener('change', () => {
      // Keyboard navigation can change the camera without a start event.
      this.intro = undefined;
      this.render();
    });
    // Resizing clears WebGL. Resize and draw in the same frame when the inspector opens.
    new ResizeObserver(() => {
      this.resizePending = true;
      this.render();
    }).observe(canvas);
    canvas.addEventListener('webglcontextrestored', () => this.render());
    this.resize();
  }

  get maxTextureSize(): number {
    return this.renderer.capabilities.maxTextureSize;
  }

  get adjustments(): Readonly<Adjustments> {
    return this.settings;
  }

  get effectiveFov(): number {
    return this.settings.fov ?? this.autoFov;
  }

  get effectivePointSize(): number {
    return this.settings.pointSize ?? this.autoPointSize;
  }

  get depthRange() {
    if (!this.current) return null;
    const { minDepth, maxDepth } = this.current.data;
    return { minDepth, maxDepth };
  }

  setDataset(data: Dataset) {
    const position = new BufferAttribute(data.positions, 3);
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', position);
    geometry.setAttribute('color', new BufferAttribute(data.colors, 3));
    geometry.setIndex(new BufferAttribute(data.points, 1));
    const points = new Points(geometry, new PointsMaterial({ vertexColors: true, sizeAttenuation: false }));
    this.depthAppearance.apply(points.material);
    // The GPU can move vertices outside their source bounds.
    points.frustumCulled = false;

    let mesh: RenderedDataset['mesh'] = null;
    let texture: Texture | null = null;
    if (data.texture) {
      texture = new Texture(data.texture);
      texture.colorSpace = SRGBColorSpace;
      texture.flipY = false;
      texture.needsUpdate = true;
      const surface = new BufferGeometry();
      surface.setAttribute('position', position);
      surface.setAttribute('uv', new BufferAttribute(data.uvs, 2));
      surface.setIndex(new BufferAttribute(data.triangles, 1));
      mesh = new Mesh(surface, new MeshBasicMaterial({ map: texture, side: DoubleSide }));
      this.depthAppearance.apply(mesh.material);
      mesh.frustumCulled = false;
      mesh.visible = false;
    }

    this.disposeDataset();
    this.current = { data, points, mesh, texture };
    this.pickPositions = undefined;
    this.scene.add(points);
    if (mesh) this.scene.add(mesh);
    this.depthAppearance.setDepthRange(data.minDepth, data.maxDepth);
    this.controls.enabled = true;
    this.resize();
    this.resetAll();
    if (!this.reducedMotion.matches) this.intro = {};
  }

  setMode(mode: ViewMode) {
    if (!this.current || (mode === 'mesh' && !this.current.mesh)) return;
    this.current.points.visible = mode === 'points';
    if (this.current.mesh) this.current.mesh.visible = mode === 'mesh';
    this.render();
  }

  pickSurface(clientX: number, clientY: number, radius: number) {
    if (!this.current) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const camera = this.controls.object;
    camera.updateMatrixWorld();
    const { data, mesh } = this.current;
    const view = {
      x: clientX - rect.left, y: clientY - rect.top, width: rect.width, height: rect.height, camera,
      slice: this.settings.depthSlice ? { ...this.settings.depthSlice, source: data.positions } : undefined,
    };
    const displayed = this.displayedPositions(data);
    return mesh?.visible ? pickMesh(displayed, data.triangles, view) : pickCloud(displayed, data.points, view, radius);
  }

  includesMark(hit: SurfaceHit) {
    const slice = this.settings.depthSlice;
    if (!slice) return true;
    const depth = -markPosition(this.current!.data.positions, hit).z;
    return depth >= slice.near && depth <= slice.far;
  }

  measure(first: SurfaceHit, second?: SurfaceHit) {
    const positions = this.current!.data.positions;
    const a = markPosition(positions, first);
    return second ? a.distanceTo(markPosition(positions, second)) : a.length();
  }

  projectMark(hit?: SurfaceHit) {
    if (!this.current) return null;
    const positions = this.displayedPositions(this.current.data);
    const point = hit ? markPosition(positions, hit) : new Vector3();
    point.project(this.controls.object);
    if (!Number.isFinite(point.z) || point.z < -1 || point.z > 1) return null;
    return { x: (point.x + 1) * this.canvas.clientWidth / 2, y: (1 - point.y) * this.canvas.clientHeight / 2 };
  }

  private displayedPositions(data: Dataset) {
    const strength = this.settings.depthStrength;
    if (this.pickPositions?.data !== data || this.pickPositions.strength !== strength) {
      this.pickPositions = { data, strength, positions: transformSurface(data.positions, data.points, data.minDepth, strength) };
    }
    return this.pickPositions.positions;
  }

  setAdjustment<Key extends keyof Adjustments>(key: Key, value: Adjustments[Key]) {
    if (!this.current || this.settings[key] === value) return;
    this.intro = undefined;
    const previous = this.settings;
    const { minDepth, medianDepth } = this.current.data;
    this.settings = { ...previous, [key]: value };

    if (this.settings.depthStrength !== previous.depthStrength) {
      const before = adjustedDepth(medianDepth, minDepth, previous.depthStrength);
      const after = adjustedDepth(medianDepth, minDepth, this.settings.depthStrength);
      // Keep the orbit direction and relative zoom about the moving reference depth.
      const scale = after / before;
      this.controls.target.multiplyScalar(scale);
      this.controls.object.position.multiplyScalar(scale);
      this.orthographic.top *= scale;
    }
    if (this.settings.projection !== previous.projection) this.switchProjection();
    this.updateProjection();
    this.updateAppearance();
    this.controls.update();
    this.adjustmentsChanged();
  }

  resetAll() {
    this.settings = DEFAULT_ADJUSTMENTS;
    this.controls.object = this.perspective;
    this.updateAppearance();
    this.reset();
    this.adjustmentsChanged();
  }

  reset() {
    if (!this.current) return;
    this.intro = undefined;
    const { minDepth, medianDepth } = this.current.data;
    const pivot = adjustedDepth(medianDepth, minDepth, this.settings.depthStrength);
    this.controls.object.position.set(0, 0, 0);
    this.controls.target.set(0, 0, -pivot);
    this.orthographic.zoom = 1;
    this.orthographic.top = perspectiveHeight(pivot, this.effectiveFov) / 2;
    this.updateProjection();
    this.controls.update();
    this.render();
  }

  private switchProjection() {
    const { target } = this.controls;
    const fov = this.effectiveFov;
    if (this.settings.projection === 'orthographic') {
      const distance = this.perspective.position.distanceTo(target);
      this.orthographic.position.copy(this.perspective.position);
      this.orthographic.top = perspectiveHeight(distance, fov) / 2;
      this.orthographic.zoom = 1;
      this.controls.object = this.orthographic;
    } else {
      const height = 2 * this.orthographic.top / this.orthographic.zoom;
      const offset = this.orthographic.position.clone().sub(target);
      this.perspective.position.copy(target).add(offset.setLength(perspectiveDistance(height, fov)));
      this.controls.object = this.perspective;
    }
  }

  private updateProjection() {
    if (!this.current) return;
    const { minDepth, maxDepth, medianDepth } = this.current.data;
    const strength = this.settings.depthStrength;
    const pivot = adjustedDepth(medianDepth, minDepth, strength);
    const lastDepth = adjustedDepth(maxDepth, minDepth, strength);
    const near = Math.min(minDepth * 0.2, pivot * 0.01);
    const far = lastDepth * 4 + pivot * 8;
    this.controls.minDistance = pivot * 0.02;
    this.controls.maxDistance = pivot * 8;

    this.perspective.near = this.orthographic.near = near;
    this.perspective.far = this.orthographic.far = far;
    this.perspective.fov = this.effectiveFov;
    this.perspective.updateProjectionMatrix();

    const top = this.orthographic.top;
    const right = top * this.perspective.aspect;
    this.orthographic.left = -right;
    this.orthographic.right = right;
    this.orthographic.bottom = -top;
    this.controls.minZoom = 2 * top / perspectiveHeight(this.controls.maxDistance, this.effectiveFov);
    this.controls.maxZoom = 2 * top / perspectiveHeight(this.controls.minDistance, this.effectiveFov);
    this.orthographic.zoom = Math.max(this.controls.minZoom, Math.min(this.controls.maxZoom, this.orthographic.zoom));
    this.orthographic.updateProjectionMatrix();
  }

  private updateAppearance() {
    if (!this.current) return;
    this.current.points.material.size = this.effectivePointSize;
    const { depthStrength, color, colormap, depthSlice } = this.settings;
    this.depthAppearance.update(depthStrength, color === 'depth', colormap, depthSlice);
  }

  private adjustmentsChanged() {
    this.dispatchEvent(new Event('adjustmentschange'));
    this.render();
  }

  private resize() {
    this.resizePending = false;
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (!width || !height) return;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
    this.perspective.aspect = width / height;
    if (this.current) {
      const { data } = this.current;
      const { width: photoWidth, height: photoHeight, camera } = data.manifest;
      const extentX = Math.max(camera.cx + 0.5, photoWidth - camera.cx - 0.5) / camera.fx;
      const extentY = Math.max(camera.cy + 0.5, photoHeight - camera.cy - 0.5) / camera.fy;
      const extent = Math.max(extentX / this.perspective.aspect, extentY);
      this.autoFov = Math.max(0.01, Math.min(179, 2 * Math.atan(extent / 0.83) * 180 / Math.PI));
      const pixelSpacing = Math.min(width / data.columns, height / data.rows);
      this.autoPointSize = Math.max(1.25, Math.min(3, pixelSpacing * 0.85));
    }
    this.updateProjection();
    this.updateAppearance();
    this.adjustmentsChanged();
  }

  private render() {
    if (this.frame) return;
    this.frame = requestAnimationFrame((now) => {
      if (this.resizePending) this.resize();
      this.frame = 0;
      if (this.intro && this.current) {
        this.intro.start ??= now;
        const { minDepth, medianDepth } = this.current.data;
        const offset = this.reducedMotion.matches ? 0 : introDollyOffset(minDepth, medianDepth, now - this.intro.start);
        this.perspective.position.z = offset;
        if (offset > 0) this.render();
        else this.intro = undefined;
      }
      this.renderer.render(this.scene, this.controls.object);
      this.dispatchEvent(new Event('viewrender'));
    });
  }

  private disposeDataset() {
    if (!this.current) return;
    const { points, mesh, texture, data } = this.current;
    this.scene.remove(points);
    points.geometry.dispose();
    points.material.dispose();
    if (mesh) {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    texture?.dispose();
    data.texture?.close();
  }
}
