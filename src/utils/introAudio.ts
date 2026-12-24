// Pure WebAudio procedural sound cue for the Cineva cinematic intro (zero external audio files).
// Original composition: deep sub-bass cinema impact with warm hall reverb,
// followed by a soft, airy harmonic shimmer as the CINEVA wordmark unfolds.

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
    // Play a 1-sample silent tick to satisfy older iOS Safari unlock quirks
    const buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(0);
  } catch {
    // Audio is strictly progressive enhancement; never block login
  }
}

function buildReverbImpulse(ctx: AudioContext): AudioBuffer {
  if (cachedImpulseBuffer && cachedImpulseBuffer.sampleRate === ctx.sampleRate) {
    return cachedImpulseBuffer;
  }
  const durationSec = 1.65;
  const sampleCount = Math.floor(ctx.sampleRate * durationSec);
  const impulse = ctx.createBuffer(2, sampleCount, ctx.sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < sampleCount; i++) {
      const progress = i / sampleCount;
      // Smooth exponential tail with slight early bloom
      const env = Math.pow(1 - progress, 2.8) * Math.min(1, i / (ctx.sampleRate * 0.015));
      const white = Math.random() * 2 - 1;
      // Simple one-pole low-pass so the reverb sounds warm & dark rather than hissy
      lp = lp + 0.18 * (white - lp);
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
 * Plays the original Cineva intro cue (~2.7s) if the AudioContext is unlocked.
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

    // Master chain with gentle limiting so mobile speakers never clip
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.88, t0);
    master.gain.setValueAtTime(0.88, t0 + 2.35);
    master.gain.exponentialRampToValueAtTime(0.0008, t0 + 2.78);
    activeMasterGain = master;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-12, t0);
    compressor.knee.setValueAtTime(18, t0);
    compressor.ratio.setValueAtTime(4, t0);
    compressor.attack.setValueAtTime(0.005, t0);
    compressor.release.setValueAtTime(0.2, t0);

    master.connect(compressor);
    compressor.connect(ctx.destination);

    // Shared warm hall reverb bus
    const reverb = ctx.createConvolver();
    reverb.buffer = buildReverbImpulse(ctx);
    const reverbGain = ctx.createGain();
    reverbGain.gain.setValueAtTime(0.42, t0);
    reverb.connect(reverbGain);
    reverbGain.connect(master);

    // --- Part 1: Deep cinema sub-bass impact ("bumbo profundo") at logo emergence (+0.34s) ---
    const hitTime = t0 + 0.34;

    const subOsc = ctx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(102, hitTime);
    subOsc.frequency.exponentialRampToValueAtTime(36, hitTime + 0.42);
    subOsc.frequency.exponentialRampToValueAtTime(30, hitTime + 1.15);

    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.0001, hitTime);
    subGain.gain.linearRampToValueAtTime(0.72, hitTime + 0.018);
    subGain.gain.exponentialRampToValueAtTime(0.26, hitTime + 0.38);
    subGain.gain.exponentialRampToValueAtTime(0.0001, hitTime + 1.25);

    subOsc.connect(subGain);
    subGain.connect(master);
    subGain.connect(reverb);
    subOsc.start(hitTime);
    subOsc.stop(hitTime + 1.3);
    activeOscillators.push(subOsc);

    // Warm low-mid body for small phone speakers that roll off below 60Hz
    const bodyOsc = ctx.createOscillator();
    bodyOsc.type = 'triangle';
    bodyOsc.frequency.setValueAtTime(132, hitTime);
    bodyOsc.frequency.exponentialRampToValueAtTime(56, hitTime + 0.24);

    const bodyFilter = ctx.createBiquadFilter();
    bodyFilter.type = 'lowpass';
    bodyFilter.frequency.setValueAtTime(340, hitTime);
    bodyFilter.frequency.exponentialRampToValueAtTime(120, hitTime + 0.55);

    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.0001, hitTime);
    bodyGain.gain.linearRampToValueAtTime(0.32, hitTime + 0.012);
    bodyGain.gain.exponentialRampToValueAtTime(0.0001, hitTime + 0.62);

    bodyOsc.connect(bodyFilter);
    bodyFilter.connect(bodyGain);
    bodyGain.connect(master);
    bodyGain.connect(reverb);
    bodyOsc.start(hitTime);
    bodyOsc.stop(hitTime + 0.68);
    activeOscillators.push(bodyOsc);

    // Short atmospheric whoosh converging right into the impact
    const whooshLen = Math.floor(ctx.sampleRate * 0.42);
    const whooshBuf = ctx.createBuffer(1, whooshLen, ctx.sampleRate);
    const wData = whooshBuf.getChannelData(0);
    for (let i = 0; i < whooshLen; i++) {
      wData[i] = Math.random() * 2 - 1;
    }
    const whooshSrc = ctx.createBufferSource();
    whooshSrc.buffer = whooshBuf;
    const whooshFilter = ctx.createBiquadFilter();
    whooshFilter.type = 'bandpass';
    whooshFilter.Q.setValueAtTime(1.4, t0);
    whooshFilter.frequency.setValueAtTime(180, t0);
    whooshFilter.frequency.exponentialRampToValueAtTime(920, hitTime + 0.04);

    const whooshGain = ctx.createGain();
    whooshGain.gain.setValueAtTime(0.0001, t0);
    whooshGain.gain.exponentialRampToValueAtTime(0.11, hitTime - 0.02);
    whooshGain.gain.exponentialRampToValueAtTime(0.0001, hitTime + 0.14);

    whooshSrc.connect(whooshFilter);
    whooshFilter.connect(whooshGain);
    whooshGain.connect(reverb);
    whooshSrc.start(t0);
    whooshSrc.stop(hitTime + 0.18);
    activeBuffers.push(whooshSrc);

    // --- Part 2: Soft luminous shimmer ("brilho sonoro") as CINEVA unfolds (+0.98s) ---
    const shimmerTime = t0 + 0.98;
    const shimmerBus = ctx.createBiquadFilter();
    shimmerBus.type = 'lowpass';
    shimmerBus.frequency.setValueAtTime(850, shimmerTime);
    shimmerBus.frequency.exponentialRampToValueAtTime(2900, shimmerTime + 0.48);
    shimmerBus.frequency.exponentialRampToValueAtTime(1350, shimmerTime + 1.45);
    shimmerBus.connect(master);
    shimmerBus.connect(reverb);

    // Original airy open A-major9 shimmer (distinct from any streaming platform)
    const voices: Array<{freq: number; gain: number; pan: number; delay: number; type: OscillatorType}> = [
      {freq: 440.0, gain: 0.068, pan: -0.35, delay: 0.0, type: 'sine'},
      {freq: 554.37, gain: 0.045, pan: 0.35, delay: 0.07, type: 'sine'},
      {freq: 659.25, gain: 0.052, pan: -0.18, delay: 0.14, type: 'triangle'},
      {freq: 987.77, gain: 0.032, pan: 0.22, delay: 0.22, type: 'sine'},
      {freq: 1318.5, gain: 0.016, pan: 0.0, delay: 0.29, type: 'sine'},
    ];

    for (const v of voices) {
      const osc = ctx.createOscillator();
      osc.type = v.type;
      const start = shimmerTime + v.delay;
      osc.frequency.setValueAtTime(v.freq, start);
      osc.detune.setValueAtTime((v.pan * 6), start);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(v.gain, start + 0.18);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 1.38);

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
      osc.stop(start + 1.42);
      activeOscillators.push(osc);
    }

    stopTimerId = window.setTimeout(() => {
      cleanupActiveNodes();
    }, 2900);

    return true;
  } catch {
    return false;
  }
}
