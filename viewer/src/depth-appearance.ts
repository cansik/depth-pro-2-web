import { DataTexture, LinearFilter, SRGBColorSpace, type Material } from 'three';
import type { Colormap, DepthSlice } from './adjustments.ts';

// Sampled uniformly from Matplotlib's Viridis and Turbo palettes.
const palettes: Record<Colormap, number[]> = {
  viridis: [
    0x440154, 0x460c5f, 0x47186a, 0x482273, 0x462d7c, 0x443781, 0x414186, 0x3d4a89,
    0x39548b, 0x355c8c, 0x31648d, 0x2e6c8e, 0x2a758e, 0x277c8e, 0x24848d, 0x228b8d,
    0x1f948b, 0x1e9b89, 0x1fa386, 0x24aa82, 0x2eb27c, 0x39b976, 0x47c06e, 0x57c665,
    0x6bcd59, 0x7ed24e, 0x92d741, 0xa7db33, 0xbfdf24, 0xd4e11a, 0xe9e419, 0xfde724,
  ],
  turbo: [
    0x30123b, 0x392972, 0x4040a1, 0x4456c7, 0x466de6, 0x4682f8, 0x4096fe, 0x34aaf8,
    0x25c0e6, 0x1ad1d2, 0x18e0bd, 0x22eba9, 0x3bf48d, 0x59fb72, 0x78fe59, 0x95fe44,
    0xaef937, 0xc3f133, 0xd6e535, 0xe7d738, 0xf4c43a, 0xfbb336, 0xfe9e2e, 0xfc8624,
    0xf66b18, 0xed550f, 0xe24209, 0xd43205, 0xc02302, 0xac1601, 0x940c01, 0x7a0402,
  ],
  grayscale: Array.from({ length: 32 }, (_, i) => Math.round(i * 255 / 31) * 0x010101),
};

export function paletteGradient(palette: Colormap) {
  const stops = palettes[palette].map((color) => `#${color.toString(16).padStart(6, '0')}`);
  return `linear-gradient(to right, ${stops.join(', ')})`;
}

function makeTexture(palette: Colormap) {
  const colors = palettes[palette];
  const pixels = new Uint8Array(colors.length * 4);
  colors.forEach((color, i) => {
    pixels.set([color >> 16, (color >> 8) & 255, color & 255, 255], i * 4);
  });
  const texture = new DataTexture(pixels, colors.length, 1);
  texture.colorSpace = SRGBColorSpace;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

export class DepthAppearance {
  private readonly textures = {
    viridis: makeTexture('viridis'),
    turbo: makeTexture('turbo'),
    grayscale: makeTexture('grayscale'),
  };
  private readonly uniforms = {
    rgbdClipNear: { value: 0 },
    rgbdClipFar: { value: 0 },
    rgbdNearest: { value: 1 },
    rgbdStrength: { value: 1 },
    rgbdDepthColors: { value: false },
    rgbdLogMin: { value: 0 },
    rgbdLogSpan: { value: 0 },
    rgbdPalette: { value: this.textures.viridis },
  };

  setDepthRange(near: number, far: number) {
    this.uniforms.rgbdNearest.value = near;
    this.uniforms.rgbdLogMin.value = Math.log2(near);
    this.uniforms.rgbdLogSpan.value = Math.log2(far) - Math.log2(near);
  }

  update(strength: number, depthColors: boolean, colormap: Colormap, slice: DepthSlice | null) {
    this.uniforms.rgbdClipNear.value = slice?.near ?? 0;
    this.uniforms.rgbdClipFar.value = slice?.far ?? 0;
    this.uniforms.rgbdStrength.value = strength;
    this.uniforms.rgbdDepthColors.value = depthColors;
    this.uniforms.rgbdPalette.value = this.textures[colormap];
  }

  apply(material: Material) {
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = `
        uniform float rgbdNearest;
        uniform float rgbdStrength;
        varying float rgbdSourceDepth;
        varying float rgbdLogDepth;
        ${shader.vertexShader.replace('#include <begin_vertex>', `
          #include <begin_vertex>
          float sourceDepth = -position.z;
          rgbdSourceDepth = sourceDepth;
          rgbdLogDepth = log2(sourceDepth);
          if (rgbdStrength != 1.0) {
            float depth = rgbdNearest + rgbdStrength * (sourceDepth - rgbdNearest);
            transformed *= depth / sourceDepth;
          }
        `)}
      `;
      shader.fragmentShader = `
        uniform float rgbdClipNear;
        uniform float rgbdClipFar;
        uniform bool rgbdDepthColors;
        uniform float rgbdLogMin;
        uniform float rgbdLogSpan;
        uniform sampler2D rgbdPalette;
        varying float rgbdSourceDepth;
        varying float rgbdLogDepth;
        ${shader.fragmentShader.replace('#include <color_fragment>', `
          #include <color_fragment>
          if (rgbdClipFar > 0.0 && (rgbdSourceDepth < rgbdClipNear || rgbdSourceDepth > rgbdClipFar)) discard;
          if (rgbdDepthColors) {
            float t = rgbdLogSpan > 0.0
              ? clamp((rgbdLogDepth - rgbdLogMin) / rgbdLogSpan, 0.0, 1.0)
              : 0.5;
            float paletteWidth = float(textureSize(rgbdPalette, 0).x);
            float u = (0.5 + t * (paletteWidth - 1.0)) / paletteWidth;
            diffuseColor.rgb = texture2D(rgbdPalette, vec2(u, 0.5)).rgb;
          }
        `)}
      `;
    };
  }
}
