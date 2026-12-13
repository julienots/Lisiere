// Ground mist folded into three.js' fog: denser near the player's foot level and in the hollows below,
// patchy in world space, fading in with distance. Lives in every lit material, so nothing ever slices
// through trunks or terrain the way mist cards do. Import before any material compiles.
import * as THREE from 'three';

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
    // ground mist: strength falls off above the player's feet, pools in hollows below
    float gfH = vFogW.y - ( cameraPosition.y - 1.65 );
    float gfLayer = exp( - max( gfH, 0.0 ) * 1.1 ) * ( 1.0 + clamp( - gfH * 0.06, 0.0, 0.6 ) );
    float gfPatch = gfNoise( vFogW.xz * 0.07 ) * 0.6 + gfNoise( vFogW.xz * 0.21 + 3.1 ) * 0.4;
    float gfAmt = gfLayer * ( 0.35 + 0.95 * gfPatch ) * ( 1.0 - exp( - vFogDepth * 0.085 ) );
    fogFactor = 1.0 - ( 1.0 - fogFactor ) * ( 1.0 - clamp( gfAmt * 0.7, 0.0, 0.82 ) );
  #else
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
  #endif
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif`;
