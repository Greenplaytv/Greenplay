import React, {useCallback, useEffect, useRef, useState} from 'react';
import * as THREE from 'three';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {EffectComposer} from 'three/addons/postprocessing/EffectComposer.js';
import {OutputPass} from 'three/addons/postprocessing/OutputPass.js';
import {RenderPass} from 'three/addons/postprocessing/RenderPass.js';
import {UnrealBloomPass} from 'three/addons/postprocessing/UnrealBloomPass.js';
import {
  buildCinevaEmblem3D,
  buildCinevaWordmark3D,
  createProceduralTextures,
  isSoftwareWebGL,
  isWebGLAvailable,
  readIntroThemePalette,
} from '../utils/cinevaIntro3D';
import {playCinevaIntroSound, stopCinevaIntroSound} from '../utils/introAudio';

const INTRO_DURATION_MS = 5000;
const FALLBACK_DURATION_MS = 1500;

interface CinevaIntroProps {
  playSound: boolean;
  onComplete: () => void;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function easeOutCubic(t: number): number {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

function easeOutQuint(t: number): number {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 5);
}

function easeInOutQuad(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

function computeCameraBaseZ(aspect: number, fovDeg: number, targetWidth: number): number {
  const vFov = THREE.MathUtils.degToRad(fovDeg);
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(0.35, aspect));
  // Ensure the full extruded C-I-N-E-V-A wordmark fits comfortably with margins in portrait & landscape
  const widthFill = aspect < 1 ? 0.84 : 0.62;
  const distForWidth = (targetWidth / 2) / (Math.tan(hFov / 2) * widthFill);
  const distForHeight = 3.2 / Math.tan(vFov / 2);
  return Math.max(distForWidth, distForHeight, 9.2);
}

export const CinevaIntro: React.FC<CinevaIntroProps> = ({playSound, onComplete}) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const completedRef = useRef(false);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const [fallbackMode] = useState<'none' | 'reduced' | 'no-webgl'>(() => {
    if (typeof window === 'undefined') return 'no-webgl';
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return 'reduced';
    }
    if (!isWebGLAvailable()) {
      return 'no-webgl';
    }
    return 'none';
  });

  const finishIntro = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true;
    stopCinevaIntroSound();
    onCompleteRef.current();
  }, []);

  // Audio playback, fallback timer, safety timeout & skip keyboard handler
  useEffect(() => {
    const useFallback = fallbackMode !== 'none';
    if (playSound && !useFallback) {
      playCinevaIntroSound();
    }

    const totalMs = useFallback ? FALLBACK_DURATION_MS : INTRO_DURATION_MS;
    const timer = window.setTimeout(finishIntro, totalMs);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        finishIntro();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
      stopCinevaIntroSound();
    };
  }, [playSound, fallbackMode, finishIntro]);

  // Real 3D Three.js WebGL cinematic sequence (5.0 seconds)
  useEffect(() => {
    if (fallbackMode !== 'none') return;
    const mount = mountRef.current;
    if (!mount) return;

    const softwareGl = isSoftwareWebGL();
    const palette = readIntroThemePalette();

    let width = Math.max(1, window.innerWidth);
    let height = Math.max(1, window.innerHeight);
    let frameId = 0;
    let isTimeoutFrame = false;
    let disposed = false;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !softwareGl,
        alpha: false,
        powerPreference: 'high-performance',
      });
    } catch {
      // Unexpected WebGL runtime init failure — skip smoothly after fallback delay
      const failTimer = window.setTimeout(finishIntro, FALLBACK_DURATION_MS);
      return () => window.clearTimeout(failTimer);
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    // Cap pixel ratio for crisp, smooth playback on mid-range Android GPUs
    const pixelRatio = softwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 1.75);
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, false);
    renderer.setClearColor(0x000000, 1);
    renderer.shadowMap.enabled = !softwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const canvas = renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    mount.appendChild(canvas);

    // Scene + horizon-matched atmospheric black fog for depth
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x000000);
    scene.fog = new THREE.FogExp2(0x000000, 0.036);

    const fov = 36;
    const camera = new THREE.PerspectiveCamera(fov, width / height, 0.1, 80);

    // Mandatory procedural studio environment reflection so metallic CINEVA bevels gleam richly
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmremGenerator.fromScene(roomEnv, 0.045);
    scene.environment = envTarget.texture;
    roomEnv.dispose();
    pmremGenerator.dispose();

    const maxAnisotropy = Math.min(renderer.capabilities.getMaxAnisotropy?.() || 1, 4);
    const textures = createProceduralTextures(maxAnisotropy);

    // --- Three-Point Studio Cinema Lighting Rig ---
    // Soft cool/dark hemisphere fill (never flat white AmbientLight)
    const hemiLight = new THREE.HemisphereLight(0xcfe0d6, 0x050907, 0.22);
    scene.add(hemiLight);

    // 1) Key light (soft warm-white front-top directional casting soft cinema shadow)
    const keyLight = new THREE.DirectionalLight(0xf8fbf9, 2.35);
    keyLight.position.set(3.2, 5.2, 8.5);
    if (!softwareGl) {
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 1;
      keyLight.shadow.camera.far = 25;
      keyLight.shadow.camera.left = -7;
      keyLight.shadow.camera.right = 7;
      keyLight.shadow.camera.top = 5;
      keyLight.shadow.camera.bottom = -5;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.025;
    }
    scene.add(keyLight);

    // 2) Theme-colored side fill light (green by default; reflects across metal faces & bevels)
    const sideAccentLight = new THREE.DirectionalLight(palette.accentLight, 2.8);
    sideAccentLight.position.set(-7.5, 1.2, 4.2);
    scene.add(sideAccentLight);

    // 3) Rim / backlight (sharp cinematic contour separation on dark obsidian & steel edges)
    const rimLight = new THREE.DirectionalLight(palette.accentLight, 2.4);
    rimLight.position.set(4.5, 3.8, -6.0);
    scene.add(rimLight);

    // Moving accent reflection sweeper grazing the front faces of CINEVA letters
    const wordmarkSweepLight = new THREE.PointLight(palette.accentLight, 0, 12, 1.4);
    wordmarkSweepLight.position.set(-5.5, -1.05, 2.4);
    scene.add(wordmarkSweepLight);

    // --- Hero 3D Assemblies ---
    const lockupGroup = new THREE.Group();
    scene.add(lockupGroup);

    // A) Composite 5-part beveled Cineva Play Emblem
    const emblem = buildCinevaEmblem3D(palette, textures);
    emblem.group.position.set(0, 0.88, 0);
    emblem.group.scale.setScalar(0.001);
    lockupGroup.add(emblem.group);

    // B) Real extruded beveled 3D metallic "CINEVA" wordmark (exact letters only!)
    const wordmark = buildCinevaWordmark3D(palette, textures);
    const wordScale = 0.92;
    wordmark.group.scale.setScalar(wordScale);
    wordmark.group.position.set(0, -1.08, 0);
    wordmark.group.visible = false;
    lockupGroup.add(wordmark.group);

    // Subtle matte stage floor with soft radial shadow plane underneath lockup
    const floorGeo = new THREE.PlaneGeometry(24, 16);
    const floorMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#040705'),
      metalness: 0.4,
      roughness: 0.72,
    });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.set(0, -1.86, -0.5);
    floorMesh.receiveShadow = true;
    scene.add(floorMesh);

    const shadowGeo = new THREE.PlaneGeometry(wordmark.totalWidth * wordScale * 1.45, 3.2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: textures.contactShadow,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
    shadowMesh.rotation.x = -Math.PI / 2;
    shadowMesh.position.set(0, -1.83, 0);
    scene.add(shadowMesh);

    // --- Thin Converging Volumetric Light Beams (Left & Right, layered in Z depth) ---
    interface BeamDef {
      mesh: THREE.Mesh;
      mat: THREE.MeshBasicMaterial;
      side: -1 | 1;
      yOff: number;
      zOff: number;
      rotZ: number;
      baseLen: number;
      phase: number;
    }
    const beams: BeamDef[] = [];
    const beamConfigs: Array<{side: -1 | 1; y: number; z: number; rot: number; h: number; len: number; light: boolean}> = [
      {side: -1, y: 0.88, z: -0.6, rot: 0.03, h: 0.42, len: 11, light: true},
      {side: 1, y: 0.88, z: -0.6, rot: -0.03, h: 0.42, len: 11, light: true},
      {side: -1, y: 1.55, z: -1.6, rot: -0.11, h: 0.24, len: 12, light: false},
      {side: 1, y: 1.55, z: -1.6, rot: 0.11, h: 0.24, len: 12, light: false},
      {side: -1, y: -0.15, z: -1.2, rot: 0.13, h: 0.2, len: 11.5, light: false},
      {side: 1, y: -0.15, z: -1.2, rot: -0.13, h: 0.2, len: 11.5, light: false},
    ];
    const sharedBeamGeo = new THREE.PlaneGeometry(1, 1);

    beamConfigs.forEach((cfg, idx) => {
      const mat = new THREE.MeshBasicMaterial({
        map: textures.beam,
        color: cfg.light ? palette.accentLight : palette.accent,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(sharedBeamGeo, mat);
      mesh.scale.set(cfg.len, cfg.h, 1);
      mesh.rotation.z = cfg.rot;
      scene.add(mesh);
      beams.push({
        mesh,
        mat,
        side: cfg.side,
        yOff: cfg.y,
        zOff: cfg.z,
        rotZ: cfg.rot,
        baseLen: cfg.len,
        phase: idx * 0.7,
      });
    });

    // --- Anamorphic Central Lens Flare ---
    const flareGeo = new THREE.PlaneGeometry(9.5, 2.2);
    const flareMat = new THREE.MeshBasicMaterial({
      map: textures.flare,
      color: palette.accentLight.clone().lerp(new THREE.Color(0xffffff), 0.42),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const flareMesh = new THREE.Mesh(flareGeo, flareMat);
    flareMesh.position.set(0, 0.88, 0.65);
    scene.add(flareMesh);

    // --- 3D Luminous Dust Particles converging with depth ---
    const particleCount = softwareGl ? 90 : width < 640 ? 110 : 170;
    const pPositions = new Float32Array(particleCount * 3);
    const pColors = new Float32Array(particleCount * 3);
    const pSeeds = new Float32Array(particleCount * 5); // side, startX, startY, startZ, speed
    const whiteCol = new THREE.Color(0xf2fff6);
    const tempColor = new THREE.Color();

    for (let i = 0; i < particleCount; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const sx = side * (3.2 + Math.random() * 8.5);
      const sy = (Math.random() - 0.5) * 6.2;
      const sz = -4.5 + Math.random() * 7.2;
      const speed = 0.45 + Math.random() * 0.85;

      pSeeds[i * 5 + 0] = side;
      pSeeds[i * 5 + 1] = sx;
      pSeeds[i * 5 + 2] = sy;
      pSeeds[i * 5 + 3] = sz;
      pSeeds[i * 5 + 4] = speed;

      pPositions[i * 3 + 0] = sx;
      pPositions[i * 3 + 1] = sy;
      pPositions[i * 3 + 2] = sz;

      tempColor.copy(i % 4 === 0 ? whiteCol : palette.accentLight);
      tempColor.multiplyScalar(0.65 + Math.random() * 0.45);
      pColors[i * 3 + 0] = tempColor.r;
      pColors[i * 3 + 1] = tempColor.g;
      pColors[i * 3 + 2] = tempColor.b;
    }

    const pGeo = new THREE.BufferGeometry();
    const pPosAttr = new THREE.BufferAttribute(pPositions, 3);
    pGeo.setAttribute('position', pPosAttr);
    pGeo.setAttribute('color', new THREE.BufferAttribute(pColors, 3));

    const pMat = new THREE.PointsMaterial({
      size: 0.14,
      map: textures.particle,
      vertexColors: true,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const particles = new THREE.Points(pGeo, pMat);
    scene.add(particles);

    // --- Post-Processing: EffectComposer + Half-Res UnrealBloomPass + OutputPass ---
    // Skipped cleanly on software WebGL (keeps exact same geometry, lighting & RoomEnvironment)
    let composer: EffectComposer | null = null;
    let bloomPass: UnrealBloomPass | null = null;
    if (!softwareGl) {
      composer = new EffectComposer(renderer);
      composer.setPixelRatio(pixelRatio);
      composer.setSize(width, height);
      composer.addPass(new RenderPass(scene, camera));
      bloomPass = new UnrealBloomPass(
        new THREE.Vector2(Math.max(1, Math.floor(width / 2)), Math.max(1, Math.floor(height / 2))),
        0.52,
        0.46,
        0.58,
      );
      composer.addPass(bloomPass);
      composer.addPass(new OutputPass());
    }

    const totalWordWidth = wordmark.totalWidth * wordScale;
    let baseCamZ = computeCameraBaseZ(width / height, fov, totalWordWidth);
    camera.position.set(0, 0.08, baseCamZ * 1.18);
    camera.lookAt(0, -0.05, 0);

    const onResize = () => {
      if (disposed) return;
      width = Math.max(1, window.innerWidth);
      height = Math.max(1, window.innerHeight);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      baseCamZ = computeCameraBaseZ(width / height, fov, totalWordWidth);
      renderer.setSize(width, height, false);
      if (composer && bloomPass) {
        composer.setSize(width, height);
        bloomPass.resolution.set(Math.max(1, Math.floor(width / 2)), Math.max(1, Math.floor(height / 2)));
      }
    };
    window.addEventListener('resize', onResize);

    if (!softwareGl) {
      renderer.compile(scene, camera);
    }

    const renderFrame = () => {
      if (composer) composer.render();
      else renderer.render(scene, camera);
    };

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (typeof gl.fenceSync !== 'function') {
        isTimeoutFrame = true;
        frameId = window.setTimeout(cb, 80);
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          isTimeoutFrame = true;
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          isTimeoutFrame = true;
          frameId = window.setTimeout(cb, 80);
        }
      };
      isTimeoutFrame = true;
      frameId = window.setTimeout(poll, 5);
    };

    const startTs = performance.now();

    const tick = (now: number) => {
      if (disposed || completedRef.current) return;
      const t = (now - startTs) / 1000;

      // --- Phase 1 (0.0s–0.7s): Pure black anticipation; Phase 2–5 animate cleanly ---
      // Camera choreography: gentle cinematic push throughout 5s
      const camZoomIn = easeOutCubic(clamp01((t - 0.6) / 3.5));
      const camFinalPush = easeInOutQuad(clamp01((t - 4.15) / 0.85));
      const targetCamZ = baseCamZ * (1.22 - 0.22 * camZoomIn - 0.08 * camFinalPush);
      const targetCamY = 0.08 - 0.14 * easeInOutQuad(clamp01((t - 2.3) / 1.4));
      camera.position.set(0, targetCamY, targetCamZ);
      camera.lookAt(0, -0.14 * easeInOutQuad(clamp01((t - 2.3) / 1.4)), 0);

      // --- Phase 2 (0.7s–2.0s): Thin converging beams + luminous depth particles + flare ---
      const beamIn = easeOutCubic(clamp01((t - 0.68) / 0.92));
      const beamOut = 1 - easeInOutQuad(clamp01((t - 2.15) / 1.15));
      const beamOpacity = beamIn * beamOut * 0.72;

      for (const b of beams) {
        const travel = easeOutCubic(clamp01((t - 0.68) / 1.12));
        const xStart = b.side * (b.baseLen * 0.52 + 4.8);
        const xEnd = b.side * (b.baseLen * 0.34 - 0.4);
        b.mesh.position.set(
          THREE.MathUtils.lerp(xStart, xEnd, travel),
          b.yOff,
          b.zOff,
        );
        b.mat.opacity = beamOpacity * (0.78 + 0.22 * Math.sin(t * 4.5 + b.phase));
      }

      // Dust particles drifting smoothly inward with depth
      const pFadeIn = easeOutCubic(clamp01((t - 0.65) / 0.75));
      const pFadeOut = 1 - easeInOutQuad(clamp01((t - 4.0) / 0.9));
      pMat.opacity = pFadeIn * pFadeOut * 0.88;
      if (pMat.opacity > 0.01) {
        const pt = Math.max(0, t - 0.6);
        for (let i = 0; i < particleCount; i++) {
          const side = pSeeds[i * 5 + 0];
          const sx = pSeeds[i * 5 + 1];
          const sy = pSeeds[i * 5 + 2];
          const sz = pSeeds[i * 5 + 3];
          const spd = pSeeds[i * 5 + 4];
          const pull = Math.min(1, pt * 0.28 * spd);
          pPositions[i * 3 + 0] = sx * (1 - pull * 0.68) - side * Math.sin(pt * 0.9 + i) * 0.12;
          pPositions[i * 3 + 1] = sy + Math.sin(pt * 1.1 + i * 0.7) * 0.18 + pt * 0.06;
          pPositions[i * 3 + 2] = sz + pt * 0.25 * spd;
        }
        pPosAttr.needsUpdate = true;
      }

      // Anamorphic lens flare peaking right as beams collide & logo materializes (~1.85s)
      const flareIn = easeOutCubic(clamp01((t - 1.25) / 0.55));
      const flareDecay = 1 - easeInOutQuad(clamp01((t - 1.9) / 1.05));
      const finalFlare = Math.sin(clamp01((t - 4.1) / 0.75) * Math.PI) * 0.42;
      flareMat.opacity = Math.min(1, flareIn * flareDecay * 0.9 + finalFlare);
      flareMesh.scale.set(0.75 + 0.55 * flareIn, 0.7 + 0.35 * (flareIn * flareDecay), 1);

      // --- Phase 3 (1.6s–3.0s): 3D Cineva Play Emblem emerges with slow zoom & sheen sweep ---
      const embIn = easeOutQuint(clamp01((t - 1.58) / 1.05));
      if (embIn > 0.001) {
        emblem.group.visible = true;
        const embScale = THREE.MathUtils.lerp(0.54, 0.86, embIn);
        emblem.group.scale.setScalar(embScale);
        emblem.group.position.y = THREE.MathUtils.lerp(0.42, 0.88, easeOutCubic(clamp01((t - 2.35) / 1.1)));
        emblem.group.position.z = THREE.MathUtils.lerp(-1.6, 0, embIn);
        // Subtle 3D tilt revealing real beveled depth before locking dead-front
        emblem.group.rotation.y = THREE.MathUtils.lerp(-0.34, 0, embIn);
        emblem.group.rotation.x = THREE.MathUtils.lerp(0.08, 0, embIn);

        const impactPulse = Math.exp(-Math.pow((t - 1.88) / 0.28, 2));
        emblem.playMat.emissiveIntensity = 0.25 + 0.7 * embIn + 0.95 * impactPulse;
        emblem.reelMat.emissiveIntensity = 0.2 + 0.46 * embIn + 0.55 * impactPulse;
        emblem.rimMat.emissiveIntensity = 0.2 + 0.3 * embIn + 0.5 * impactPulse;

        // Moving white specular sheen sweeping across the emblem bevels (1.9s–3.1s)
        const sheenT = clamp01((t - 1.9) / 1.15);
        emblem.sheenLight.position.x = THREE.MathUtils.lerp(-3.2, 3.2, sheenT);
        emblem.sheenLight.intensity = Math.sin(sheenT * Math.PI) * 14.0;
      } else {
        emblem.group.visible = false;
      }

      // --- Phase 4 (2.6s–4.2s): Real 3D extruded metallic C-I-N-E-V-A letters ---
      const wmGlobal = clamp01((t - 2.55) / 0.25);
      if (wmGlobal > 0) {
        wordmark.group.visible = true;
        shadowMat.opacity = easeOutCubic(clamp01((t - 2.65) / 0.9)) * 0.6;
        for (const item of wordmark.letters) {
          const lt = easeOutQuint(clamp01((t - (2.6 + item.index * 0.11)) / 0.85));
          item.mesh.visible = lt > 0.002;
          if (!item.mesh.visible) continue;
          const depthZ = THREE.MathUtils.lerp(-2.2, 0, lt);
          item.mesh.position.set(item.baseX, item.baseY - (1 - lt) * 0.14, depthZ);
          item.mesh.rotation.y = THREE.MathUtils.lerp(0.28, 0, lt);
          item.mesh.rotation.x = THREE.MathUtils.lerp(-0.14, 0, lt);
          const sc = THREE.MathUtils.lerp(0.84, 1.0, lt);
          item.mesh.scale.set(sc, sc, sc);
        }

        // Sweep green reflection light across all beveled metallic letter faces (3.0s–4.35s)
        const wsT = clamp01((t - 2.95) / 1.4);
        wordmarkSweepLight.position.set(
          THREE.MathUtils.lerp(-5.6, 5.6, wsT),
          -1.0,
          2.6,
        );
        wordmarkSweepLight.intensity = Math.sin(wsT * Math.PI) * 22.0;

        // Subtle emissive rim gleam during final hold
        const holdGlow = easeInOutQuad(clamp01((t - 3.6) / 0.85));
        wordmark.frontMetalMat.emissiveIntensity = 0.25 + 0.18 * holdGlow;
        wordmark.accentMetalMat.emissiveIntensity = 0.24 + 0.42 * holdGlow;
      }

      // Dynamic bloom intensity: peak gently on impact & final glow without washing out metal edges
      if (bloomPass) {
        const finalLift = Math.sin(clamp01((t - 4.15) / 0.78) * Math.PI) * 0.34;
        const impactBloom = Math.exp(-Math.pow((t - 1.88) / 0.3, 2)) * 0.38;
        bloomPass.strength = 0.44 + impactBloom + finalLift;
      }

      // Keep lights awakening cleanly from 0.0–0.7s pitch black
      const rigIn = easeOutCubic(clamp01((t - 0.58) / 0.95));
      keyLight.intensity = 2.45 * rigIn;
      sideAccentLight.intensity = 3.1 * rigIn;
      rimLight.intensity = 2.6 * rigIn;
      hemiLight.intensity = 0.26 * rigIn;

      renderFrame();

      if (softwareGl) {
        afterDraw(() => tick(performance.now()));
      } else {
        isTimeoutFrame = false;
        frameId = window.requestAnimationFrame(tick);
      }
    };

    isTimeoutFrame = false;
    frameId = window.requestAnimationFrame(tick);

    return () => {
      disposed = true;
      if (isTimeoutFrame) {
        window.clearTimeout(frameId);
      } else {
        window.cancelAnimationFrame(frameId);
      }
      window.removeEventListener('resize', onResize);

      // Thorough GPU resource disposal so zero memory leaks linger after intro finishes
      scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh || (obj as THREE.Points).isPoints) {
          const m = obj as THREE.Mesh;
          m.geometry?.dispose();
          const mat = m.material;
          if (Array.isArray(mat)) {
            mat.forEach((entry) => entry.dispose());
          } else {
            mat?.dispose();
          }
        }
      });
      textures.dispose();
      envTarget.dispose();
      composer?.dispose();
      renderer.dispose();
      if (canvas.parentNode === mount) {
        mount.removeChild(canvas);
      }
    };
  }, [fallbackMode, finishIntro]);

  // Static accessible fallback (reduced-motion OR WebGL unavailable): emblem + CINEVA only, 1.5s
  if (fallbackMode !== 'none') {
    return (
      <div
        onClick={finishIntro}
        role="button"
        tabIndex={0}
        aria-label="Abertura Cineva — toque para pular"
        className="fixed inset-0 z-[100] bg-[#000000] flex flex-col items-center justify-center px-6 select-none cursor-pointer focus:outline-none"
      >
        <svg
          viewBox="0 0 40 40"
          fill="none"
          className="w-20 h-20 sm:w-24 sm:h-24 mb-5"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="cineva-fb-bg" x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#161E19" />
              <stop offset="100%" stopColor="#070A08" />
            </linearGradient>
            <linearGradient id="cineva-fb-ring" x1="6" y1="8" x2="29" y2="33" gradientUnits="userSpaceOnUse">
              <stop offset="0%" style={{stopColor: 'var(--cineva-accent-light)'}} />
              <stop offset="100%" style={{stopColor: 'var(--cineva-accent)'}} />
            </linearGradient>
          </defs>
          <rect
            x="1.5"
            y="1.5"
            width="37"
            height="37"
            rx="11"
            fill="url(#cineva-fb-bg)"
            style={{stroke: 'var(--cineva-accent-light)'}}
            strokeOpacity="0.5"
            strokeWidth="1.25"
          />
          <path
            d="M27.6 11.7C25.3 9.3 22 7.8 18.4 7.8C11.4 7.8 5.8 13.4 5.8 20.4C5.8 27.4 11.4 33 18.4 33C22 33 25.3 31.5 27.6 29.1L24.2 25.8C22.8 27.3 20.7 28.2 18.4 28.2C14.1 28.2 10.6 24.7 10.6 20.4C10.6 16.1 14.1 12.6 18.4 12.6C20.7 12.6 22.8 13.5 24.2 15L27.6 11.7Z"
            fill="url(#cineva-fb-ring)"
          />
          <path d="M13.5 9.1L18.4 12.8" stroke="#080C0A" strokeWidth="1.2" strokeLinecap="round" />
          <path d="M7 16.5L11.6 15.8" stroke="#080C0A" strokeWidth="1.2" strokeLinecap="round" />
          <path d="M7.2 24.8L11.4 22.8" stroke="#080C0A" strokeWidth="1.2" strokeLinecap="round" />
          <path
            d="M17.8 15.6C17.8 14.8 18.7 14.3 19.4 14.7L27.4 19.5C28.1 19.9 28.1 20.9 27.4 21.3L19.4 26.1C18.7 26.5 17.8 26 17.8 25.2V15.6Z"
            style={{fill: 'var(--cineva-accent-light)'}}
          />
        </svg>
        <div className="font-display font-bold text-3xl sm:text-4xl tracking-[0.28em] pl-[0.28em] leading-none">
          <span className="text-[#F5F7F5]">CINE</span>
          <span className="text-[var(--cineva-accent-light)]">VA</span>
        </div>
      </div>
    );
  }

  return (
    <div
      onClick={finishIntro}
      role="button"
      tabIndex={0}
      aria-label="Abertura Cineva — toque para pular"
      className="cineva-intro-overlay fixed inset-0 z-[100] bg-[#000000] overflow-hidden select-none cursor-pointer focus:outline-none"
    >
      {/* Isolated WebGL canvas mount (zero backdrop-filter anywhere over canvas) */}
      <div ref={mountRef} className="absolute inset-0 w-full h-full" />

      {/* Soft cinema letterbox bars */}
      <div
        className="cineva-intro-bar-top pointer-events-none fixed inset-x-0 top-0 bg-gradient-to-b from-[#000000] via-[#000000] to-transparent z-20"
        aria-hidden="true"
      />
      <div
        className="cineva-intro-bar-bottom pointer-events-none fixed inset-x-0 bottom-0 bg-gradient-to-t from-[#000000] via-[#000000] to-transparent z-20"
        aria-hidden="true"
      />
    </div>
  );
};
