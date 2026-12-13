// Renderer + lightweight mobile post chain: HDR scene target (MSAA when allowed) -> bright pass -> 4-level bloom ->
// composite (ACES tone map, exposure, fear chromatic aberration and warp, vignette, grain, fades). Dynamic resolution.
import * as THREE from 'three';

const FS_VERT = `varying vec2 vUv; void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

function fsMesh(material) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const m = new THREE.Mesh(g, material);
  m.frustumCulled = false;
  return m;
}

export class Renderer {
  constructor(canvas, quality) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false, depth: true });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.setClearColor(0x000000, 1);
    this.gl = this.renderer.getContext();
    this.quality = quality;
    this.scale = 1;            // dynamic resolution factor
    this.post = true;
    this.fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.fx = { fear: 0, fade: 0, exposure: 1.35, flash: 0, red: 0, time: 0, letterbox: 0, desat: 0, sight: 0 };

    this.brightMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uThreshold: { value: 0.9 } },
      vertexShader: FS_VERT,
      fragmentShader: `uniform sampler2D tSrc; uniform float uThreshold; varying vec2 vUv;
void main(){ vec3 c = texture2D(tSrc, vUv).rgb; float l = max(max(c.r,c.g),c.b);
  float k = smoothstep(uThreshold, uThreshold * 2.2, l); gl_FragColor = vec4(c * k, 1.0); }`,
      depthTest: false, depthWrite: false,
    });
    this.blurMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uOff: { value: 1 } },
      vertexShader: FS_VERT,
      fragmentShader: `uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uOff; varying vec2 vUv;
void main(){ vec2 o = uTexel * uOff;
  vec3 c = texture2D(tSrc, vUv).rgb * 4.0;
  c += texture2D(tSrc, vUv + vec2(o.x, o.y)).rgb + texture2D(tSrc, vUv + vec2(-o.x, o.y)).rgb + texture2D(tSrc, vUv + vec2(o.x, -o.y)).rgb + texture2D(tSrc, vUv - o).rgb;
  c += (texture2D(tSrc, vUv + vec2(o.x*2.0, 0.0)).rgb + texture2D(tSrc, vUv - vec2(o.x*2.0, 0.0)).rgb + texture2D(tSrc, vUv + vec2(0.0, o.y*2.0)).rgb + texture2D(tSrc, vUv - vec2(0.0, o.y*2.0)).rgb) * 0.5;
  gl_FragColor = vec4(c / 10.0, 1.0); }`,
      depthTest: false, depthWrite: false,
    });
    this.addMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uK: { value: 1 } },
      vertexShader: FS_VERT,
      fragmentShader: `uniform sampler2D tSrc; uniform float uK; varying vec2 vUv; void main(){ gl_FragColor = vec4(texture2D(tSrc, vUv).rgb * uK, 1.0); }`,
      blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, transparent: true,
    });
    this.compMat = new THREE.ShaderMaterial({
      uniforms: {
        tScene: { value: null }, tBloom: { value: null }, uFear: { value: 0 }, uFade: { value: 0 }, uExposure: { value: 1 },
        uTime: { value: 0 }, uFlash: { value: 0 }, uRed: { value: 0 }, uAspect: { value: 1 }, uLetter: { value: 0 }, uDesat: { value: 0 }, uBloomK: { value: 0.9 }, uSight: { value: 0 },
      },
      vertexShader: FS_VERT,
      fragmentShader: `
uniform sampler2D tScene, tBloom; uniform float uFear, uFade, uExposure, uTime, uFlash, uRed, uAspect, uLetter, uDesat, uBloomK, uSight; varying vec2 vUv;
vec3 aces(vec3 x){ const float a=2.51,b=0.03,c=2.43,d=0.59,e=0.14; return clamp((x*(a*x+b))/(x*(c*x+d)+e),0.0,1.0); }
float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }
vec3 toSRGB(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1.0/2.4)) - 0.055, step(0.0031308, c)); }
void main(){
  vec2 uv = vUv;
  vec2 cc = uv - 0.5;
  // fear warp: breathing barrel distortion
  float w = uFear * (0.012 + 0.008 * sin(uTime * 2.3));
  uv += cc * dot(cc, cc) * w * 8.0;
  float ca = uFear * 0.006 + 0.0006;
  vec3 col;
  col.r = texture2D(tScene, uv + cc * ca).r;
  col.g = texture2D(tScene, uv).g;
  col.b = texture2D(tScene, uv - cc * ca).b;
  col += texture2D(tBloom, uv).rgb * uBloomK;
  col *= uExposure;
  col = aces(col);
  // fear desaturation with a cold tint
  float l = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(col, vec3(l) * vec3(0.92, 0.98, 1.06), clamp(uDesat + uFear * 0.35, 0.0, 1.0));
  // 霊視 spirit sight: the living world drains to cold ink, only spirits keep their colour (the red
  // silhouette is drawn additively and is far brighter than the scene, so it survives the grade)
  if (uSight > 0.001) {
    float sl = dot(col, vec3(0.299, 0.587, 0.114));
    vec3 ink = vec3(sl * 0.55) * vec3(0.78, 0.92, 1.12);
    float mx = max(col.g, col.b);
    float spiritK = smoothstep(0.08, 0.2, col.r) * (1.0 - smoothstep(0.22, 0.38, mx / max(col.r, 1e-3)));  // only deep reds
    col = mix(col, mix(ink, col, spiritK), uSight);
    col += vec3(0.03, 0.045, 0.07) * uSight * smoothstep(0.25, 0.75, length(cc)) * (0.75 + 0.25 * sin(uTime * 1.7));
  }
  // vignette, stronger with fear
  float v = smoothstep(0.85, 0.2, length(cc * vec2(uAspect * 0.85, 1.0)));
  col *= mix(1.0, v, 0.55 + uFear * 0.35 + uSight * 0.3);
  col = mix(col, vec3(0.35, 0.0, 0.0), uRed * (1.0 - v) * 0.8);
  col += vec3(uFlash);
  col = toSRGB(col);
  // film grain (in display space)
  float g = hash(uv * vec2(1920.0, 1080.0) + fract(uTime * 7.13) * 100.0) - 0.5;
  col += g * (0.035 + uFear * 0.05);
  // letterbox for cinematic moments
  float lb = uLetter * 0.11;
  if (vUv.y < lb || vUv.y > 1.0 - lb) col = vec3(0.0);
  col *= 1.0 - uFade;
  gl_FragColor = vec4(col, 1.0);
}`,
      depthTest: false, depthWrite: false,
    });
    this.copyMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uFade: { value: 0 } }, vertexShader: FS_VERT,
      fragmentShader: `uniform sampler2D tSrc; uniform float uFade; varying vec2 vUv;
vec3 aces(vec3 x){ const float a=2.51,b=0.03,c=2.43,d=0.59,e=0.14; return clamp((x*(a*x+b))/(x*(c*x+d)+e),0.0,1.0); }
void main(){ gl_FragColor = vec4(pow(aces(texture2D(tSrc, vUv).rgb), vec3(1.0/2.2)) * (1.0-uFade), 1.0); }`,
      depthTest: false, depthWrite: false,
    });
    this.quad = fsMesh(this.compMat);
    this.targets = null;
    this.resize();
    this.frameTimes = [];
  }

  setQuality(q) { this.quality = q; this.resize(); }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    const pr = Math.min(window.devicePixelRatio || 1, this.quality.maxPixelRatio) * this.scale;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.canvas.style.width = w + 'px'; this.canvas.style.height = h + 'px';
    const W = Math.max(2, Math.floor(w * pr)), H = Math.max(2, Math.floor(h * pr));
    this.width = W; this.height = H;
    this.compMat.uniforms.uAspect.value = w / h;
    if (this.targets) for (const t of Object.values(this.targets).flat()) t.dispose();
    const type = this.quality.halfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;
    const scene = new THREE.WebGLRenderTarget(W, H, { type, samples: this.quality.msaa, depthBuffer: true });
    const levels = [];
    // bloom starts at half resolution on high quality, quarter elsewhere (it is blurred anyway)
    const sh = this.quality.name === 'high' ? 1 : 2;
    let bw = W >> sh, bh = H >> sh;
    for (let i = 0; i < 4; i++) {
      levels.push(new THREE.WebGLRenderTarget(Math.max(1, bw), Math.max(1, bh), { type, depthBuffer: false }));
      bw >>= 1; bh >>= 1;
    }
    const levels2 = levels.map(l => new THREE.WebGLRenderTarget(l.width, l.height, { type, depthBuffer: false }));
    this.targets = { scene, levels, levels2 };
  }

  _pass(mat, target) {
    this.quad.material = mat;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.quad, this.fsCam);
  }

  render(scene, camera, dt) {
    const r = this.renderer;
    const fx = this.fx;
    fx.time += dt;
    if (!this.post) {
      r.setRenderTarget(null);
      r.toneMapping = THREE.ACESFilmicToneMapping;
      r.render(scene, camera);
      r.toneMapping = THREE.NoToneMapping;
      return;
    }
    const T = this.targets;
    r.setRenderTarget(T.scene);
    r.clear();
    r.render(scene, camera);
    // bloom
    this.brightMat.uniforms.tSrc.value = T.scene.texture;
    this._pass(this.brightMat, T.levels[0]);
    for (let i = 0; i < T.levels.length; i++) {
      const src = i === 0 ? T.levels[0] : T.levels[i - 1];
      this.blurMat.uniforms.tSrc.value = src.texture;
      this.blurMat.uniforms.uTexel.value.set(1 / src.width, 1 / src.height);
      this.blurMat.uniforms.uOff.value = 1.0;
      this._pass(this.blurMat, i === 0 ? T.levels2[0] : T.levels[i]);
      if (i === 0) { this.blurMat.uniforms.tSrc.value = T.levels2[0].texture; this._pass(this.blurMat, T.levels[0]); }
    }
    // upsample: add smaller levels into larger ones
    for (let i = T.levels.length - 1; i > 0; i--) {
      this.addMat.uniforms.tSrc.value = T.levels[i].texture;
      this.addMat.uniforms.uK.value = 0.85;
      this.quad.material = this.addMat;
      r.setRenderTarget(T.levels[i - 1]);
      r.autoClear = false;
      r.render(this.quad, this.fsCam);
      r.autoClear = true;
    }
    const U = this.compMat.uniforms;
    U.tScene.value = T.scene.texture; U.tBloom.value = T.levels[0].texture;
    U.uFear.value = fx.fear; U.uFade.value = fx.fade; U.uExposure.value = fx.exposure; U.uTime.value = fx.time;
    U.uFlash.value = fx.flash; U.uRed.value = fx.red; U.uLetter.value = fx.letterbox; U.uDesat.value = fx.desat; U.uSight.value = fx.sight;
    this._pass(this.compMat, null);
  }

  // dynamic resolution: keep frame time near the budget. Each change reallocates the render targets
  // (a visible hitch), so it only moves after sustained evidence, waits between moves, and freezes
  // once it starts to oscillate.
  adapt(dt) {
    if (!this.quality.dynamic || this._dynLocked) return;
    if (dt > 0.25) return;                       // ignore resume / tab-switch spikes
    this.frameTimes.push(dt);
    this._dynCool = (this._dynCool || 0) - dt;
    if (this.frameTimes.length < 60) return;
    const sorted = this.frameTimes.slice().sort((a, b) => a - b);
    const med = sorted[sorted.length >> 1];       // median: one GC pause must not drop the resolution
    this.frameTimes.length = 0;
    const budget = 1 / this.quality.targetFps;
    this._over = med > budget * 1.12 ? (this._over || 0) + 1 : 0;
    this._under = med < budget * 0.72 ? (this._under || 0) + 1 : 0;
    if (this._dynCool > 0) return;
    let s = this.scale, dir = 0;
    if (this._over >= 2) { s = Math.max(0.5, s - 0.12); dir = -1; }
    else if (this._under >= 4) { s = Math.min(1, s + 0.06); dir = 1; }
    if (!dir || Math.abs(s - this.scale) < 0.01) return;
    if (this._lastDir && dir !== this._lastDir) this._flips = (this._flips || 0) + 1;
    this._lastDir = dir;
    if (this._flips >= 3 && dir > 0) { this._dynLocked = true; return; }   // settled: stop hunting
    this.scale = s; this._over = this._under = 0; this._dynCool = 4;
    this.resize();
  }
}
