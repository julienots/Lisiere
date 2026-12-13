// Ground mist folded into three.js' fog: denser near the player's foot level and in the hollows below,
// patchy in world space, fading in with distance. Lives in every lit material, so nothing ever slices
// through trunks or terrain the way mist cards do. Import before any material compiles.
import * as THREE from 'three';

// shared, per-frame uniforms handed to every material as it compiles (the stock fog uniforms are copied per
// material, so a time value cannot ride on them)
export const GF = { time: { value: 0 }, lantern: { value: 0 } };
{
  const wrap = (fn) => {
    const w = function (sh, r) { sh.uniforms.gfTime = GF.time; sh.uniforms.gfLantern = GF.lantern; return fn.call(this, sh, r); };
    w.toString = () => fn.toString();          // three keys programs on this text: keep each material's own
    return w;
  };
  const def = wrap(THREE.Material.prototype.onBeforeCompile);
  Object.defineProperty(THREE.Material.prototype, 'onBeforeCompile', {
    configurable: true,
    get() { return this._gfObc || def; },
    set(fn) { this._gfObc = wrap(fn); },
  });
}

THREE.ShaderChunk.fog_pars_vertex = /* glsl */`
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogW;
#endif`;

THREE.ShaderChunk.fog_vertex = /* glsl */`
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  // world position from view space: the view matrix is rigid, so w = R^T * mv + cameraPosition
  vFogW = transpose( mat3( viewMatrix ) ) * mvPosition.xyz + cameraPosition;
#endif`;

THREE.ShaderChunk.fog_pars_fragment = /* glsl */`
#ifdef USE_FOG
  uniform vec3 fogColor;
  uniform float gfTime, gfLantern;
  varying float vFogDepth;
  varying vec3 vFogW;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
  float gfHash( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
  float gfNoise( vec2 p ) {
    vec2 i = floor( p ), f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
    return mix( mix( gfHash( i ), gfHash( i + vec2( 1, 0 ) ), f.x ), mix( gfHash( i + vec2( 0, 1 ) ), gfHash( i + vec2( 1, 1 ) ), f.x ), f.y );
  }
#endif`;

THREE.ShaderChunk.fog_fragment = /* glsl */`
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
    // ground mist: banks that roll with the wind, thicker in places, pooled in hollows below the player's feet
    float gfH = vFogW.y - ( cameraPosition.y - 1.65 );
    vec2 gfD = vFogW.xz - vec2( 0.62, 0.46 ) * gfTime * 0.55;
    float gfN1 = gfNoise( gfD * 0.065 );
    float gfN2 = gfNoise( gfD * 0.19 + vec2( 3.1, -1.7 ) + gfTime * 0.03 );
    float gfN3 = gfNoise( vFogW.xz * 0.55 + vec2( -0.4, 0.7 ) * gfTime * 0.35 );
    float gfTop = 0.45 + 1.7 * gfN1 + 0.35 * gfN2;
    float gfLayer = exp( - max( gfH, 0.0 ) * 1.5 / gfTop ) * ( 1.0 + clamp( - gfH * 0.06, 0.0, 0.6 ) );
    float gfPatch = gfN1 * 0.5 + gfN2 * 0.32 + gfN3 * 0.18;
    float gfAmt = gfLayer * ( 0.25 + 1.05 * gfPatch ) * ( 1.0 - exp( - vFogDepth * 0.11 ) );
    float gfMist = clamp( gfAmt * 0.8, 0.0, 0.86 );
    // the mist catches a little moonlight, and the lantern's glow close by
    vec3 gfCol = fogColor * 1.35 + vec3( 0.16, 0.075, 0.025 ) * gfLantern * exp( - vFogDepth * 0.2 );
  #else
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
  #endif
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
  #ifdef FOG_EXP2
    gl_FragColor.rgb = mix( gl_FragColor.rgb, gfCol, gfMist * ( 1.0 - fogFactor ) );
  #endif
#endif`;
