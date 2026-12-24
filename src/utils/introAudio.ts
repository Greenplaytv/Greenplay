// Pure WebAudio procedural sound cue for the 5-second Cineva 3D cinematic intro.
// Zero external audio files. Original composition:
//   0.0s–0.7s: silence & anticipation
//   0.7s–1.8s: faint converging air swell
//   ~1.8s: deep sub-bass cinema impact ("bumbo profundo") with warm hall reverb
//   ~3.0s: soft luminous harmonic shimmer ("brilho sonoro") as 3D CINEVA emerges
//   4.2s–5.0s: gentle decay to silence

let sharedAudioCtx: AudioContext | null = null;
let activeMasterGain: GainNode | null = null;
let activeOscillators: OscillatorNode[] = [];
let activeBuffers: AudioBufferSourceNode[] = [];
let cachedImpulseBuffer: AudioBuffer | null = null;
let stopTimerId: number | null = null;

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return win.AudioContext || win.webkitAudioContext || null;
}

function getOrCreateContext(): AudioContext | null {
  const Ctor = getAudioContextConstructor();
  if (!Ctor) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    try {
      sharedAudioCtx = new Ctor();
      cachedImpulseBuffer = null;
    } catch {
      return null;
    }
  }
  return sharedAudioCtx;
}

/**
 * Unlocks / resumes the shared AudioContext synchronously inside a user gesture
 * (e.g., tapping "Entrar") so sound can play reliably after an async login response.
 */
export function unlockIntroAudio(): void {
  try {
    const ctx = getOrCreateContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    // 1-sample silent tick for older iOS Safari unlock quirks
    const buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(0);
  } catch {
    // Audio is progressive enhancement; never block login
  }
}

function buildReverbImpulse(ctx: AudioContext): AudioBuffer {
  if (cachedImpulseBuffer && cachedImpulseBuffer.sampleRate === ctx.sampleRate) {
    return cachedImpulseBuffer;
  }
  const durationSec = 2.05;
  const sampleCount = Math.floor(ctx.sampleRate * durationSec);
  const impulse = ctx.createBuffer(2, sampleCount, ctx.sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < sampleCount; i++) {
      const progress = i / sampleCount;
      const env = Math.pow(1 - progress, 2.55) * Math.min(1, i / (ctx.sampleRate * 0.018));
      const white = Math.random() * 2 - 1;
      lp = lp + 0.16 * (white - lp);
      data[i] = lp * env;
    }
  }

  cachedImpulseBuffer = impulse;
  return impulse;
}

function cleanupActiveNodes(): void {
  if (stopTimerId !== null) {
    window.clearTimeout(stopTimerId);
    stopTimerId = null;
  }
  for (const osc of activeOscillators) {
    try {
      osc.stop();
      osc.disconnect();
    } catch {
      // Ignore already-stopped nodes
    }
  }
  for (const src of activeBuffers) {
    try {
      src.stop();
      src.disconnect();
    } catch {
      // Ignore already-stopped nodes
    }
  }
  activeOscillators = [];
  activeBuffers = [];
  if (activeMasterGain) {
    try {
      activeMasterGain.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    activeMasterGain = null;
  }
}

/**
 * Gently fades out and stops any active intro audio (used on skip or unmount).
 */
export function stopCinevaIntroSound(): void {
  if (!sharedAudioCtx || !activeMasterGain) {
    cleanupActiveNodes();
    return;
  }
  try {
    const now = sharedAudioCtx.currentTime;
    const gain = activeMasterGain.gain;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(Math.max(gain.value, 0.0001), now);
    gain.linearRampToValueAtTime(0.0001, now + 0.09);
  } catch {
    // Fallback to immediate cleanup below
  }
  if (stopTimerId !== null) {
    window.clearTimeout(stopTimerId);
  }
  stopTimerId = window.setTimeout(() => {
    cleanupActiveNodes();
  }, 110);
}

/**
 * Plays the original 5.0s Cineva cinema cue if AudioContext is unlocked.
 * Returns true if playback was scheduled.
 */
export function playCinevaIntroSound(): boolean {
  try {
    cleanupActiveNodes();
    const ctx = getOrCreateContext();
    if (!ctx) return false;

    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    if (ctx.state !== 'running') {
      return false;
    }

    const t0 = ctx.currentTime + 0.02;

    // Master chain with gentle ceiling so phone speakers never clip
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.9, t0);
    master.gain.setValueAtTime(0.9, t0 + 4.25);
    master.gain.exponentialRampToValueAtTime(0.0008, t0 + 4.95);
    activeMasterGain = master;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-12, t0);
    compressor.knee.setValueAtTime(18, t0);
    compressor.ratio.setValueAtTime(4, t0);
    compressor.attack.setValueAtTime(0.005, t0);
    compressor.release.setValueAtTime(0.22, t0);

    master.connect(compressor);
    compressor.connect(ctx.destination);

    // Shared dark cinema hall reverb bus
    const reverb = ctx.createConvolver();
    reverb.buffer = buildReverbImpulse(ctx);
    const reverbGain = ctx.createGain();
    reverbGain.gain.setValueAtTime(0.46, t0);
    reverb.connect(reverbGain);
    reverbGain.connect(master);

    // --- 0.72s–1.80s: Subtle converging atmospheric swell ---
    const swellStart = t0 + 0.72;
    const hitTime = t0 + 1.8;
    const swellLen = Math.floor(ctx.sampleRate * 1.25);
    const swellBuf = ctx.createBuffer(1, swellLen, ctx.sampleRate);
    const sData = swellBuf.getChannelData(0);
    for (let i = 0; i < swellLen; i++) {
      sData[i] = Math.random() * 2 - 1;
    }
    const swellSrc = ctx.createBufferSource();
    swellSrc.buffer = swellBuf;

    const swellFilter = ctx.createBiquadFilter();
    swellFilter.type = 'bandpass';
    swellFilter.Q.setValueAtTime(1.6, swellStart);
    swellFilter.frequency.setValueAtTime(150, swellStart);
    swellFilter.frequency.exponentialRampToValueAtTime(860, hitTime + 0.05);

    const swellGain = ctx.createGain();
    swellGain.gain.setValueAtTime(0.0001, swellStart);
    swellGain.gain.exponentialRampToValueAtTime(0.11, hitTime - 0.03);
    swellGain.gain.exponentialRampToValueAtTime(0.0001, hitTime + 0.2);

    swellSrc.connect(swellFilter);
    swellFilter.connect(swellGain);
    swellGain.connect(reverb);
    swellSrc.start(swellStart);
    swellSrc.stop(hitTime + 0.22);
    activeBuffers.push(swellSrc);

    // --- ~1.80s: Deep cinema sub-bass impact ("bumbo profundo com reverberação") ---
    const subOsc = ctx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(106, hitTime);
    subOsc.frequency.exponentialRampToValueAtTime(36, hitTime + 0.45);
    subOsc.frequency.exponentialRampToValueAtTime(29, hitTime + 1.45);

    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.0001, hitTime);
    subGain.gain.linearRampToValueAtTime(0.76, hitTime + 0.018);
    subGain.gain.exponentialRampToValueAtTime(0.28, hitTime + 0.46);
    subGain.gain.exponentialRampToValueAtTime(0.0001, hitTime + 1.65);

    subOsc.connect(subGain);
    subGain.connect(master);
    subGain.connect(reverb);
    subOsc.start(hitTime);
    subOsc.stop(hitTime + 1.7);
    activeOscillators.push(subOsc);

    // Warm low-mid punch so small phone speakers convey weight clearly
    const bodyOsc = ctx.createOscillator();
    bodyOsc.type = 'triangle';
    bodyOsc.frequency.setValueAtTime(140, hitTime);
    bodyOsc.frequency.exponentialRampToValueAtTime(52, hitTime + 0.26);

    const bodyFilter = ctx.createBiquadFilter();
    bodyFilter.type = 'lowpass';
    bodyFilter.frequency.setValueAtTime(360, hitTime);
    bodyFilter.frequency.exponentialRampToValueAtTime(115, hitTime + 0.65);

    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.0001, hitTime);
    bodyGain.gain.linearRampToValueAtTime(0.35, hitTime + 0.014);
    bodyGain.gain.exponentialRampToValueAtTime(0.0001, hitTime + 0.72);

    bodyOsc.connect(bodyFilter);
    bodyFilter.connect(bodyGain);
    bodyGain.connect(master);
    bodyGain.connect(reverb);
    bodyOsc.start(hitTime);
    bodyOsc.stop(hitTime + 0.78);
    activeOscillators.push(bodyOsc);

    // --- ~3.00s: Soft luminous harmonic shimmer ("brilho sonoro suave") as 3D CINEVA reveals ---
    const shimmerTime = t0 + 3.0;
    const shimmerBus = ctx.createBiquadFilter();
    shimmerBus.type = 'lowpass';
    shimmerBus.frequency.setValueAtTime(780, shimmerTime);
    shimmerBus.frequency.exponentialRampToValueAtTime(3100, shimmerTime + 0.52);
    shimmerBus.frequency.exponentialRampToValueAtTime(1250, shimmerTime + 1.75);
    shimmerBus.connect(master);
    shimmerBus.connect(reverb);

    // Original airy open A-major9 shimmer (distinct from any streaming brand)
    const voices: Array<{freq: number; gain: number; pan: number; delay: number; type: OscillatorType}> = [
      {freq: 440.0, gain: 0.068, pan: -0.38, delay: 0.0, type: 'sine'},
      {freq: 554.37, gain: 0.044, pan: 0.36, delay: 0.08, type: 'sine'},
      {freq: 659.25, gain: 0.054, pan: -0.18, delay: 0.16, type: 'triangle'},
      {freq: 987.77, gain: 0.032, pan: 0.24, delay: 0.24, type: 'sine'},
      {freq: 1318.5, gain: 0.017, pan: 0.0, delay: 0.32, type: 'sine'},
    ];

    for (const v of voices) {
      const osc = ctx.createOscillator();
      osc.type = v.type;
      const start = shimmerTime + v.delay;
      osc.frequency.setValueAtTime(v.freq, start);
      osc.detune.setValueAtTime(v.pan * 6, start);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(v.gain, start + 0.22);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 1.62);

      osc.connect(g);
      if (typeof ctx.createStereoPanner === 'function') {
        const panner = ctx.createStereoPanner();
        panner.pan.setValueAtTime(v.pan, start);
        g.connect(panner);
        panner.connect(shimmerBus);
      } else {
        g.connect(shimmerBus);
      }

      osc.start(start);
      osc.stop(start + 1.68);
      activeOscillators.push(osc);
    }

    stopTimerId = window.setTimeout(() => {
      cleanupActiveNodes();
    }, 5100);

    return true;
  } catch {
    return false;
  }
}
