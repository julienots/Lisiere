// Night sky dome: gradient, moon with halo, stars, slow drifting clouds. One draw call, follows the camera.
import * as THREE from 'three';

export class Sky {
  constructor(moonDir) {
    this.uniforms = {
      uTime: { value: 0 },
      uMoonDir: { value: moonDir.clone().normalize() },
      uZenith: { value: new THREE.Color(0.006, 0.010, 0.022) },
      uHorizon: { value: new THREE.Color(0.040, 0.052, 0.070) },
      uDawn: { value: 0 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      side: THREE.BackSide, depthWrite: false, fog: false,
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position = p.xyww; }`,
      fragmentShader: `
varying vec3 vDir; uniform float uTime; uniform vec3 uMoonDir, uZenith, uHorizon; uniform float uDawn;
float h(vec3 p){ return fract(sin(dot(p, vec3(12.9898,78.233,45.164)))*43758.5453); }
float n3(vec3 p){ vec3 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
 return mix(mix(mix(h(i),h(i+vec3(1,0,0)),f.x),mix(h(i+vec3(0,1,0)),h(i+vec3(1,1,0)),f.x),f.y),
            mix(mix(h(i+vec3(0,0,1)),h(i+vec3(1,0,1)),f.x),mix(h(i+vec3(0,1,1)),h(i+vec3(1,1,1)),f.x),f.y),f.z); }
float fbm(vec3 p){ float s=0.0,a=0.5; for(int i=0;i<5;i++){ s+=a*n3(p); p*=2.03; a*=0.5; } return s; }
void main(){
  vec3 d = normalize(vDir);
  float up = clamp(d.y, -0.2, 1.0);
  vec3 col = mix(uHorizon, uZenith, smoothstep(0.0, 0.6, up));
  // dawn
  vec3 dawnH = vec3(0.55,0.32,0.22), dawnZ = vec3(0.16,0.22,0.36);
  col = mix(col, mix(dawnH, dawnZ, smoothstep(0.0,0.5,up)), uDawn);
  // stars
  vec3 sp = d * 380.0; vec3 ci = floor(sp);
  float st = h(ci); float tw = 0.6 + 0.4*sin(uTime*2.0 + st*80.0);
  float star = smoothstep(0.9965, 1.0, st) * smoothstep(0.05, 0.3, up) * tw * (1.0-uDawn);
  col += vec3(0.75,0.8,1.0) * star * 0.9;
  // moon
  float md = dot(d, uMoonDir);
  float disc = smoothstep(0.99935, 0.99955, md);
  float craters = fbm(d*900.0);
  col += vec3(0.95,0.93,0.86) * disc * (0.75 + 0.35*craters) * 1.6;
  col += vec3(0.30,0.36,0.48) * pow(max(md,0.0), 400.0) * 0.6;
  col += vec3(0.10,0.13,0.20) * pow(max(md,0.0), 18.0) * 0.35;
  // clouds (lit by the moon at their edges)
  vec3 cp = vec3(d.xz / max(d.y, 0.06) * 1.2, 0.0) + vec3(uTime*0.006, uTime*0.002, uTime*0.01);
  float c = smoothstep(0.48, 0.78, fbm(cp));
  float lit = pow(max(md,0.0), 8.0);
  vec3 cloudCol = mix(vec3(0.018,0.022,0.03), vec3(0.16,0.17,0.2), lit) + uDawn*vec3(0.3,0.2,0.18);
  col = mix(col, cloudCol, c * smoothstep(0.0, 0.25, up) * 0.9);
  // below the horizon fade into fog colour
  col = mix(col, uHorizon, smoothstep(0.02, -0.15, d.y));
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(400, 32, 16), mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
    this.mesh.name = 'sky';
  }
  update(dt, camPos) {
    this.uniforms.uTime.value += dt;
    this.mesh.position.copy(camPos);
  }
}
