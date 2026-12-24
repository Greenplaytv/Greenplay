import * as THREE from 'three';

export interface IntroThemePalette {
  accent: THREE.Color;
  accentLight: THREE.Color;
  accentDark: THREE.Color;
}

export interface ProceduralTextures {
  particle: THREE.CanvasTexture;
  beam: THREE.CanvasTexture;
  flare: THREE.CanvasTexture;
  contactShadow: THREE.CanvasTexture;
  metalRoughness: THREE.CanvasTexture;
  metalBump: THREE.CanvasTexture;
  dispose: () => void;
}

/**
 * Safely detects software WebGL rasterizers (SwiftShader, llvmpipe, WARP)
 * from the renderer string (never UA sniffing) and frees the probe context immediately.
 */
export function isSoftwareWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export function isWebGLAvailable(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export function readIntroThemePalette(): IntroThemePalette {
  let accentHex = '#22c55e';
  let lightHex = '#4ade80';
  let strongHex = '#16a34a';
  try {
    const styles = getComputedStyle(document.documentElement);
    const a = styles.getPropertyValue('--cineva-accent').trim();
    const l = styles.getPropertyValue('--cineva-accent-light').trim();
    const s = styles.getPropertyValue('--cineva-accent-strong').trim();
    if (a) accentHex = a;
    if (l) lightHex = l;
    if (s) strongHex = s;
  } catch {
    // Default emerald fallback
  }
  return {
    accent: new THREE.Color(accentHex),
    accentLight: new THREE.Color(lightHex),
    accentDark: new THREE.Color(strongHex),
  };
}

export function createProceduralTextures(maxAnisotropy: number): ProceduralTextures {
  // 1) Soft circular luminous particle sprite
  const pCanvas = document.createElement('canvas');
  pCanvas.width = 64;
  pCanvas.height = 64;
  const pCtx = pCanvas.getContext('2d')!;
  const pGrad = pCtx.createRadialGradient(32, 32, 0, 32, 32, 32);
  pGrad.addColorStop(0, 'rgba(255,255,255,1)');
  pGrad.addColorStop(0.22, 'rgba(255,255,255,0.85)');
  pGrad.addColorStop(0.55, 'rgba(255,255,255,0.22)');
  pGrad.addColorStop(1, 'rgba(255,255,255,0)');
  pCtx.fillStyle = pGrad;
  pCtx.fillRect(0, 0, 64, 64);
  const particle = new THREE.CanvasTexture(pCanvas);
  particle.colorSpace = THREE.SRGBColorSpace;

  // 2) Thin tapered volumetric light beam texture (bright narrow core, smooth falloff)
  const bCanvas = document.createElement('canvas');
  bCanvas.width = 256;
  bCanvas.height = 64;
  const bCtx = bCanvas.getContext('2d')!;
  const bHoriz = bCtx.createLinearGradient(0, 0, 256, 0);
  bHoriz.addColorStop(0, 'rgba(255,255,255,0)');
  bHoriz.addColorStop(0.35, 'rgba(255,255,255,0.45)');
  bHoriz.addColorStop(0.88, 'rgba(255,255,255,0.95)');
  bHoriz.addColorStop(1, 'rgba(255,255,255,0)');
  bCtx.fillStyle = bHoriz;
  bCtx.fillRect(0, 0, 256, 64);
  bCtx.globalCompositeOperation = 'destination-in';
  const bVert = bCtx.createLinearGradient(0, 0, 0, 64);
  bVert.addColorStop(0, 'rgba(255,255,255,0)');
  bVert.addColorStop(0.36, 'rgba(255,255,255,0.35)');
  bVert.addColorStop(0.5, 'rgba(255,255,255,1)');
  bVert.addColorStop(0.64, 'rgba(255,255,255,0.35)');
  bVert.addColorStop(1, 'rgba(255,255,255,0)');
  bCtx.fillStyle = bVert;
  bCtx.fillRect(0, 0, 256, 64);
  const beam = new THREE.CanvasTexture(bCanvas);
  beam.colorSpace = THREE.SRGBColorSpace;

  // 3) Anamorphic horizontal lens flare sprite
  const fCanvas = document.createElement('canvas');
  fCanvas.width = 512;
  fCanvas.height = 128;
  const fCtx = fCanvas.getContext('2d')!;
  const fStreak = fCtx.createLinearGradient(0, 64, 512, 64);
  fStreak.addColorStop(0, 'rgba(255,255,255,0)');
  fStreak.addColorStop(0.32, 'rgba(255,255,255,0.18)');
  fStreak.addColorStop(0.5, 'rgba(255,255,255,0.96)');
  fStreak.addColorStop(0.68, 'rgba(255,255,255,0.18)');
  fStreak.addColorStop(1, 'rgba(255,255,255,0)');
  fCtx.fillStyle = fStreak;
  fCtx.fillRect(0, 58, 512, 12);
  const fCore = fCtx.createRadialGradient(256, 64, 0, 256, 64, 62);
  fCore.addColorStop(0, 'rgba(255,255,255,0.98)');
  fCore.addColorStop(0.28, 'rgba(255,255,255,0.45)');
  fCore.addColorStop(1, 'rgba(255,255,255,0)');
  fCtx.fillStyle = fCore;
  fCtx.fillRect(190, 0, 132, 128);
  const flare = new THREE.CanvasTexture(fCanvas);
  flare.colorSpace = THREE.SRGBColorSpace;

  // 4) Soft radial contact shadow beneath 3D lockup
  const sCanvas = document.createElement('canvas');
  sCanvas.width = 256;
  sCanvas.height = 256;
  const sCtx = sCanvas.getContext('2d')!;
  const sGrad = sCtx.createRadialGradient(128, 128, 8, 128, 128, 124);
  sGrad.addColorStop(0, 'rgba(0,0,0,0.85)');
  sGrad.addColorStop(0.55, 'rgba(0,0,0,0.38)');
  sGrad.addColorStop(1, 'rgba(0,0,0,0)');
  sCtx.fillStyle = sGrad;
  sCtx.fillRect(0, 0, 256, 256);
  const contactShadow = new THREE.CanvasTexture(sCanvas);
  contactShadow.colorSpace = THREE.SRGBColorSpace;

  // 5) Anisotropic horizontal brushed metal roughness & bump maps (linear space)
  const mCanvas = document.createElement('canvas');
  mCanvas.width = 256;
  mCanvas.height = 256;
  const mCtx = mCanvas.getContext('2d')!;
  mCtx.fillStyle = 'rgb(74,74,74)';
  mCtx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y++) {
    const shade = 44 + Math.floor(Math.random() * 54);
    mCtx.fillStyle = `rgba(${shade},${shade},${shade},0.65)`;
    mCtx.fillRect(0, y, 256, 1);
  }
  const metalRoughness = new THREE.CanvasTexture(mCanvas);
  metalRoughness.wrapS = THREE.RepeatWrapping;
  metalRoughness.wrapT = THREE.RepeatWrapping;
  metalRoughness.repeat.set(2, 2);
  metalRoughness.anisotropy = maxAnisotropy;

  const metalBump = new THREE.CanvasTexture(mCanvas);
  metalBump.wrapS = THREE.RepeatWrapping;
  metalBump.wrapT = THREE.RepeatWrapping;
  metalBump.repeat.set(2, 2);
  metalBump.anisotropy = maxAnisotropy;

  return {
    particle,
    beam,
    flare,
    contactShadow,
    metalRoughness,
    metalBump,
    dispose: () => {
      particle.dispose();
      beam.dispose();
      flare.dispose();
      contactShadow.dispose();
      metalRoughness.dispose();
      metalBump.dispose();
    },
  };
}

function createRoundedRectPath(
  width: number,
  height: number,
  radius: number,
): THREE.Shape {
  const hw = width / 2;
  const hh = height / 2;
  const r = Math.min(radius, hw, hh);
  const s = new THREE.Shape();
  s.moveTo(-hw + r, -hh);
  s.lineTo(hw - r, -hh);
  s.quadraticCurveTo(hw, -hh, hw, -hh + r);
  s.lineTo(hw, hh - r);
  s.quadraticCurveTo(hw, hh, hw - r, hh);
  s.lineTo(-hw + r, hh);
  s.quadraticCurveTo(-hw, hh, -hw, hh - r);
  s.lineTo(-hw, -hh + r);
  s.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  return s;
}

function createRoundedRectHole(
  width: number,
  height: number,
  radius: number,
): THREE.Path {
  const hw = width / 2;
  const hh = height / 2;
  const r = Math.min(radius, hw, hh);
  const p = new THREE.Path();
  p.moveTo(-hw + r, -hh);
  p.lineTo(hw - r, -hh);
  p.quadraticCurveTo(hw, -hh, hw, -hh + r);
  p.lineTo(hw, hh - r);
  p.quadraticCurveTo(hw, hh, hw - r, hh);
  p.lineTo(-hw + r, hh);
  p.quadraticCurveTo(-hw, hh, -hw, hh - r);
  p.lineTo(-hw, -hh + r);
  p.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  return p;
}

/**
 * Builds the hero Cineva Play Emblem as a composite 5-part beveled 3D group:
 * 1) Dark obsidian anodized chassis
 * 2) Metallic outer accent bezel frame
 * 3) Sculpted open-C cinema reel arc
 * 4) 3 precision film-sprocket divider ribs
 * 5) Prominent raised luminous 3D play prism
 */
export function buildCinevaEmblem3D(
  palette: IntroThemePalette,
  textures: ProceduralTextures,
): {
  group: THREE.Group;
  playMat: THREE.MeshPhysicalMaterial;
  reelMat: THREE.MeshPhysicalMaterial;
  rimMat: THREE.MeshPhysicalMaterial;
  sheenLight: THREE.PointLight;
} {
  const group = new THREE.Group();
  const s = 1 / 14.5; // Normalize 40x40 brand SVG coordinates into ~2.75 world units

  const chassisMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#0c1210'),
    metalness: 0.88,
    roughness: 0.34,
    roughnessMap: textures.metalRoughness,
    bumpMap: textures.metalBump,
    bumpScale: 0.004,
    clearcoat: 0.72,
    clearcoatRoughness: 0.16,
    envMapIntensity: 1.3,
  });

  const rimMat = new THREE.MeshPhysicalMaterial({
    color: palette.accentLight.clone().multiplyScalar(0.85),
    emissive: palette.accent.clone(),
    emissiveIntensity: 0.42,
    metalness: 0.94,
    roughness: 0.16,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08,
    envMapIntensity: 1.6,
  });

  const reelMat = new THREE.MeshPhysicalMaterial({
    color: palette.accent.clone(),
    emissive: palette.accentDark.clone(),
    emissiveIntensity: 0.62,
    metalness: 0.76,
    roughness: 0.22,
    roughnessMap: textures.metalRoughness,
    clearcoat: 0.95,
    clearcoatRoughness: 0.1,
    envMapIntensity: 1.45,
  });

  const playMat = new THREE.MeshPhysicalMaterial({
    color: palette.accentLight.clone(),
    emissive: palette.accent.clone(),
    emissiveIntensity: 0.92,
    metalness: 0.68,
    roughness: 0.14,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
    envMapIntensity: 1.6,
  });

  const ribMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#060908'),
    metalness: 0.7,
    roughness: 0.45,
  });

  // Part 1: Back obsidian chassis housing
  const chassisShape = createRoundedRectPath(2.42, 2.42, 0.7);
  const chassisGeo = new THREE.ExtrudeGeometry(chassisShape, {
    depth: 0.28,
    curveSegments: 20,
    bevelEnabled: true,
    bevelThickness: 0.06,
    bevelSize: 0.045,
    bevelSegments: 4,
  });
  chassisGeo.center();
  const chassisMesh = new THREE.Mesh(chassisGeo, chassisMat);
  chassisMesh.position.z = -0.06;
  chassisMesh.castShadow = true;
  chassisMesh.receiveShadow = true;
  group.add(chassisMesh);

  // Part 2: Outer beveled metallic rim frame
  const rimShape = createRoundedRectPath(2.5, 2.5, 0.73);
  rimShape.holes.push(createRoundedRectHole(2.26, 2.26, 0.62));
  const rimGeo = new THREE.ExtrudeGeometry(rimShape, {
    depth: 0.14,
    curveSegments: 20,
    bevelEnabled: true,
    bevelThickness: 0.032,
    bevelSize: 0.022,
    bevelSegments: 3,
  });
  rimGeo.center();
  const rimMesh = new THREE.Mesh(rimGeo, rimMat);
  rimMesh.position.z = 0.07;
  group.add(rimMesh);

  // Part 3: Sculpted open-C film reel arc (matching BrandLogo.tsx proportions)
  const cx = (18.4 - 20) * s;
  const cy = (20 - 20.4) * s;
  const outerR = 12.6 * s;
  const innerR = 7.8 * s;
  const startAngle = THREE.MathUtils.degToRad(44);
  const endAngle = THREE.MathUtils.degToRad(316);

  const arcShape = new THREE.Shape();
  arcShape.absarc(cx, cy, outerR, startAngle, endAngle, false);
  arcShape.absarc(cx, cy, innerR, endAngle, startAngle, true);
  arcShape.closePath();

  const arcGeo = new THREE.ExtrudeGeometry(arcShape, {
    depth: 0.18,
    curveSegments: 36,
    bevelEnabled: true,
    bevelThickness: 0.038,
    bevelSize: 0.02,
    bevelSegments: 3,
  });
  arcGeo.translate(0, 0, -0.09);
  const arcMesh = new THREE.Mesh(arcGeo, reelMat);
  arcMesh.position.z = 0.15;
  arcMesh.castShadow = true;
  group.add(arcMesh);

  // Part 4: 3 machined sprocket divider ribs across the C-reel arc
  const ribAngles = [122, 168, 214];
  const ribGeo = new THREE.BoxGeometry(outerR - innerR + 0.06, 0.075, 0.11);
  for (const deg of ribAngles) {
    const rad = THREE.MathUtils.degToRad(deg);
    const midR = (outerR + innerR) / 2;
    const rib = new THREE.Mesh(ribGeo, ribMat);
    rib.position.set(cx + Math.cos(rad) * midR, cy + Math.sin(rad) * midR, 0.255);
    rib.rotation.z = rad;
    group.add(rib);
  }

  // Part 5: Prominent raised rounded 3D play prism
  const playShape = new THREE.Shape();
  const px1 = -0.14;
  const pyTop = 0.42;
  const pyBot = -0.42;
  const pxTip = 0.56;
  const rCorner = 0.09;

  playShape.moveTo(px1, pyTop - rCorner);
  playShape.quadraticCurveTo(px1, pyTop, px1 + rCorner * 1.15, pyTop - rCorner * 0.55);
  playShape.lineTo(pxTip - rCorner, rCorner * 0.55);
  playShape.quadraticCurveTo(pxTip, 0, pxTip - rCorner, -rCorner * 0.55);
  playShape.lineTo(px1 + rCorner * 1.15, pyBot + rCorner * 0.55);
  playShape.quadraticCurveTo(px1, pyBot, px1, pyBot + rCorner);
  playShape.closePath();

  const playGeo = new THREE.ExtrudeGeometry(playShape, {
    depth: 0.26,
    curveSegments: 16,
    bevelEnabled: true,
    bevelThickness: 0.058,
    bevelSize: 0.032,
    bevelSegments: 4,
  });
  playGeo.translate(0, 0, -0.13);
  const playMesh = new THREE.Mesh(playGeo, playMat);
  playMesh.position.set(0.03, 0, 0.24);
  playMesh.castShadow = true;
  group.add(playMesh);

  // Local moving glint light to sweep real specular highlights across bevels
  const sheenLight = new THREE.PointLight(0xffffff, 0, 6.5, 1.5);
  sheenLight.position.set(-2.4, 0.6, 1.75);
  group.add(sheenLight);

  return {group, playMat, reelMat, rimMat, sheenLight};
}

// --- Sculpted Geometric 3D Display Font for exact letters: C, I, N, E, V, A ---
// Zero external font JSON dependency: instant load, crisp cinema-title proportions,
// smooth arcs, punched counter hole on A, true beveled ExtrudeGeometry depth.

interface SculptedLetterSpec {
  width: number;
  buildShape: () => THREE.Shape;
}

const LETTER_HEIGHT = 1.0;
const STROKE = 0.21;

const LETTER_SPECS: Record<string, SculptedLetterSpec> = {
  C: {
    width: 0.96,
    buildShape: () => {
      const s = new THREE.Shape();
      const cx = 0.5;
      const cy = 0.5;
      const ro = 0.51;
      const ri = 0.3;
      const gap = THREE.MathUtils.degToRad(36);
      s.absarc(cx, cy, ro, gap, Math.PI * 2 - gap, false);
      s.absarc(cx, cy, ri, Math.PI * 2 - gap, gap, true);
      s.closePath();
      return s;
    },
  },
  I: {
    width: 0.24,
    buildShape: () => {
      const s = new THREE.Shape();
      s.moveTo(0, 0);
      s.lineTo(STROKE + 0.02, 0);
      s.lineTo(STROKE + 0.02, LETTER_HEIGHT);
      s.lineTo(0, LETTER_HEIGHT);
      s.closePath();
      return s;
    },
  },
  N: {
    width: 0.88,
    buildShape: () => {
      const w = 0.88;
      const h = LETTER_HEIGHT;
      const st = STROKE;
      const diag = 0.23;
      const s = new THREE.Shape();
      s.moveTo(0, 0);
      s.lineTo(st, 0);
      s.lineTo(st, h - 0.33);
      s.lineTo(w - st, 0);
      s.lineTo(w, 0);
      s.lineTo(w, h);
      s.lineTo(w - st, h);
      s.lineTo(w - st, 0.33);
      s.lineTo(st, h);
      s.lineTo(0, h);
      s.closePath();
      void diag;
      return s;
    },
  },
  E: {
    width: 0.78,
    buildShape: () => {
      const w = 0.78;
      const mw = 0.67; // Optically balanced middle arm
      const h = LETTER_HEIGHT;
      const st = STROKE;
      const midBot = h * 0.5 - st * 0.44;
      const midTop = h * 0.5 + st * 0.44;
      const s = new THREE.Shape();
      s.moveTo(0, 0);
      s.lineTo(w, 0);
      s.lineTo(w, st);
      s.lineTo(st, st);
      s.lineTo(st, midBot);
      s.lineTo(mw, midBot);
      s.lineTo(mw, midTop);
      s.lineTo(st, midTop);
      s.lineTo(st, h - st);
      s.lineTo(w, h - st);
      s.lineTo(w, h);
      s.lineTo(0, h);
      s.closePath();
      return s;
    },
  },
  V: {
    width: 0.94,
    buildShape: () => {
      const w = 0.94;
      const h = LETTER_HEIGHT;
      const cx = w / 2;
      const st = STROKE + 0.02;
      const tipHalf = 0.11;
      const s = new THREE.Shape();
      s.moveTo(cx - tipHalf, 0);
      s.lineTo(cx + tipHalf, 0);
      s.lineTo(w, h);
      s.lineTo(w - st, h);
      s.lineTo(cx, 0.25);
      s.lineTo(st, h);
      s.lineTo(0, h);
      s.closePath();
      return s;
    },
  },
  A: {
    width: 0.98,
    buildShape: () => {
      const w = 0.98;
      const h = LETTER_HEIGHT;
      const cx = w / 2;
      const leg = 0.22;
      const barBot = 0.23;
      const barTop = 0.41;
      const topHalf = 0.11;

      const s = new THREE.Shape();
      s.moveTo(0, 0);
      s.lineTo(leg, 0);
      s.lineTo(leg + 0.08, barBot);
      s.lineTo(w - leg - 0.08, barBot);
      s.lineTo(w - leg, 0);
      s.lineTo(w, 0);
      s.lineTo(cx + topHalf, h);
      s.lineTo(cx - topHalf, h);
      s.closePath();

      // Punched triangular inner counter hole for real 3D negative space
      const hole = new THREE.Path();
      hole.moveTo(leg + 0.135, barTop);
      hole.lineTo(w - leg - 0.135, barTop);
      hole.lineTo(cx, h - 0.25);
      hole.closePath();
      s.holes.push(hole);
      return s;
    },
  },
};

export interface WordmarkLetter3D {
  mesh: THREE.Mesh;
  baseX: number;
  baseY: number;
  index: number;
}

/**
 * Builds the word "CINEVA" as real extruded, beveled 3D metallic letters
 * with dark brushed steel front/bevel sheen and subtle theme-accent side reflection.
 */
export function buildCinevaWordmark3D(
  palette: IntroThemePalette,
  textures: ProceduralTextures,
): {
  group: THREE.Group;
  letters: WordmarkLetter3D[];
  totalWidth: number;
  frontMetalMat: THREE.MeshPhysicalMaterial;
  sideMetalMat: THREE.MeshPhysicalMaterial;
  accentMetalMat: THREE.MeshPhysicalMaterial;
} {
  const group = new THREE.Group();
  const word = 'CINEVA';
  const letterSpacing = 0.34;
  const extrudeDepth = 0.34;

  // Dark brushed cinematic steel face material (catches crisp white key & green side reflections)
  const frontMetalMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#27302c'),
    metalness: 0.94,
    roughness: 0.21,
    roughnessMap: textures.metalRoughness,
    bumpMap: textures.metalBump,
    bumpScale: 0.004,
    clearcoat: 0.92,
    clearcoatRoughness: 0.09,
    emissive: new THREE.Color('#060c09'),
    emissiveIntensity: 0.35,
    envMapIntensity: 1.85,
  });

  // Slightly brighter brushed-accent bevel/side material so 3D depth reads unmistakably even in silhouette
  const sideMetalMat = new THREE.MeshPhysicalMaterial({
    color: palette.accent.clone().lerp(new THREE.Color('#1f2c26'), 0.45),
    metalness: 0.92,
    roughness: 0.28,
    emissive: palette.accentDark.clone(),
    emissiveIntensity: 0.24,
    envMapIntensity: 1.5,
  });

  // Subtle signature theme highlight on final "VA" accent bevels echoing Cineva brand identity
  const accentMetalMat = new THREE.MeshPhysicalMaterial({
    color: palette.accentLight.clone().lerp(new THREE.Color('#2d3e36'), 0.35),
    metalness: 0.9,
    roughness: 0.18,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08,
    emissive: palette.accent.clone(),
    emissiveIntensity: 0.32,
    envMapIntensity: 1.8,
  });

  // Measure total word width for exact horizontal centering
  const widths = word.split('').map((ch) => LETTER_SPECS[ch].width);
  const totalWidth =
    widths.reduce((acc, w) => acc + w, 0) + letterSpacing * (word.length - 1);

  const letters: WordmarkLetter3D[] = [];
  let cursorX = -totalWidth / 2;

  word.split('').forEach((ch, index) => {
    const spec = LETTER_SPECS[ch];
    const shape = spec.buildShape();
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: extrudeDepth,
      curveSegments: 28,
      bevelEnabled: true,
      bevelThickness: 0.056,
      bevelSize: 0.03,
      bevelSegments: 4,
    });
    // Center each glyph locally so reveal rotation & scale pivot symmetrically
    geo.computeBoundingBox();
    const box = geo.boundingBox!;
    const cx = (box.min.x + box.max.x) / 2;
    const cy = (box.min.y + box.max.y) / 2;
    const cz = (box.min.z + box.max.z) / 2;
    geo.translate(-cx, -cy, -cz);
    geo.computeVertexNormals();

    // ExtrudeGeometry assigns group 0 to front/back caps+bevels and group 1 to side walls
    const materials =
      index >= 4
        ? [accentMetalMat, sideMetalMat]
        : [frontMetalMat, sideMetalMat];

    const mesh = new THREE.Mesh(geo, materials);
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    const baseX = cursorX + spec.width / 2;
    const baseY = 0;
    mesh.position.set(baseX, baseY, 0);

    group.add(mesh);
    letters.push({mesh, baseX, baseY, index});

    cursorX += spec.width + letterSpacing;
  });

  return {
    group,
    letters,
    totalWidth,
    frontMetalMat,
    sideMetalMat,
    accentMetalMat,
  };
}
