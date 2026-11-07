/* Background music, synthesised with the Web Audio API (no audio files).
   Three short original pieces that loop seamlessly:
     1 "Klavier"    – warm piano arpeggios over soft chords
     2 "Traumklang" – slow pads with sparse bell notes
     3 "Lo-fi"      – mellow electric piano, soft bass and brushed hi-hats
   Exposes window.BirthdayMusic; used by app.js. Works with an AudioContext
   or an OfflineAudioContext (for rendering previews). */
(() => {
  'use strict';

  const freq = (m) => 440 * 2 ** ((m - 69) / 12);

  function prng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ------------------------------------------------------------ output chain

  function makeBus(ctx, destination, volume) {
    const input = ctx.createGain();
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 7000;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.ratio.value = 3;
    comp.attack.value = 0.01;
    comp.release.value = 0.3;
    const master = ctx.createGain();
    master.gain.value = volume;

    // Simple generated reverb (deterministic noise tail).
    const verb = ctx.createConvolver();
    const len = Math.floor(ctx.sampleRate * 3.2);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    const r = prng(7);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (r() * 2 - 1) * (1 - i / len) ** 3;
    }
    verb.buffer = ir;
    const send = ctx.createGain();
    send.gain.value = 0.32;

    input.connect(tone);
    tone.connect(comp);
    input.connect(send);
    send.connect(verb);
    verb.connect(comp);
    comp.connect(master);
    master.connect(destination);
    return { input, master, send };
  }

  // ------------------------------------------------------------ instruments

  function piano(ctx, out, t, m, vel, len) {
    const f = freq(m);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1400 + vel * 3200;
    lp.Q.value = 0.3;
    const g = ctx.createGain();
    const body = 3.2 * Math.max(0.45, 1 - (m - 60) / 48); // higher notes decay faster
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vel, t + 0.008);
    g.gain.exponentialRampToValueAtTime(vel * 0.35, t + 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, t + Math.min(body, len + 0.6));
    lp.connect(g);
    g.connect(out);
    const end = t + Math.min(body, len + 0.6) + 0.05;
    [[1, 1], [2, 0.42], [3, 0.16], [4, 0.07], [5, 0.035]].forEach(([k, a], i) => {
      const o = ctx.createOscillator();
      const og = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = f * k * (1 + 0.0006 * i * i); // slight stretch
      og.gain.value = a;
      o.connect(og);
      og.connect(lp);
      o.start(t);
      o.stop(end);
    });
  }

  function pad(ctx, out, t, notes, len, level) {
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(500, t);
    lp.frequency.linearRampToValueAtTime(1100, t + len * 0.5);
    lp.frequency.linearRampToValueAtTime(600, t + len + 2);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(level, t + Math.min(2.2, len * 0.4));
    g.gain.setValueAtTime(level, t + len);
    g.gain.linearRampToValueAtTime(0.0001, t + len + 2.5);
    lp.connect(g);
    g.connect(out);
    notes.forEach((m) => {
      [-7, 7].forEach((cents) => {
        const o = ctx.createOscillator();
        o.type = 'triangle';
        o.frequency.value = freq(m);
        o.detune.value = cents;
        const og = ctx.createGain();
        og.gain.value = 0.5 / notes.length;
        o.connect(og);
        og.connect(lp);
        o.start(t);
        o.stop(t + len + 2.6);
      });
    });
  }

  function bell(ctx, out, t, m, vel) {
    const f = freq(m);
    [[1, 1, 3.2], [2.76, 0.35, 1.2], [5.4, 0.12, 0.5]].forEach(([k, a, d]) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = f * k;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vel * a, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(g);
      g.connect(out);
      o.start(t);
      o.stop(t + d + 0.05);
    });
  }

  function epiano(ctx, out, t, m, vel, len) {
    const f = freq(m);
    const car = ctx.createOscillator();
    const mod = ctx.createOscillator();
    const modGain = ctx.createGain();
    const g = ctx.createGain();
    car.frequency.value = f;
    mod.frequency.value = f;
    modGain.gain.setValueAtTime(f * 1.4 * vel * 2, t);
    modGain.gain.exponentialRampToValueAtTime(f * 0.15, t + 0.7);
    mod.connect(modGain);
    modGain.connect(car.frequency);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vel, t + 0.006);
    g.gain.exponentialRampToValueAtTime(vel * 0.45, t + 0.9);
    g.gain.setValueAtTime(vel * 0.45, t + len);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len + 0.5);
    car.connect(g);
    g.connect(out);
    const end = t + len + 0.55;
    car.start(t);
    mod.start(t);
    car.stop(end);
    mod.stop(end);
  }

  function bass(ctx, out, t, m, vel, len) {
    const o = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    const g = ctx.createGain();
    o.type = 'triangle';
    o.frequency.value = freq(m);
    lp.type = 'lowpass';
    lp.frequency.value = 320;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vel, t + 0.02);
    g.gain.exponentialRampToValueAtTime(vel * 0.6, t + 0.3);
    g.gain.setValueAtTime(vel * 0.6, t + len);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len + 0.25);
    o.connect(lp);
    lp.connect(g);
    g.connect(out);
    o.start(t);
    o.stop(t + len + 0.3);
  }

  let noiseBuf = null;
  function hat(ctx, out, t, vel) {
    if (!noiseBuf || noiseBuf.sampleRate !== ctx.sampleRate) {
      const n = Math.floor(ctx.sampleRate * 0.2);
      noiseBuf = ctx.createBuffer(1, n, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      const r = prng(3);
      for (let i = 0; i < n; i++) d[i] = r() * 2 - 1;
    }
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 7500;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vel, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
    s.connect(hp);
    hp.connect(g);
    g.connect(out);
    s.start(t);
    s.stop(t + 0.1);
  }

  // ------------------------------------------------------------ pieces

  const PIECES = [
    null, // 0 = off
    {
      name: 'Klavier',
      bpm: 68,
      volume: 0.8,
      // D major: Dmaj7 – Bm7 – Gmaj7 – A(add9), then Dmaj7 – F#m7 – Gmaj7 – Asus4/A
      bars: [
        { bass: 38, chord: [62, 66, 69, 73] },
        { bass: 35, chord: [62, 66, 69, 71] },
        { bass: 31, chord: [62, 66, 67, 71] },
        { bass: 33, chord: [61, 64, 69, 71] },
        { bass: 38, chord: [62, 66, 69, 73] },
        { bass: 42, chord: [61, 64, 66, 69] },
        { bass: 31, chord: [62, 66, 67, 71] },
        { bass: 33, chord: [62, 64, 69, 71] }
      ],
      melody: [74, 76, 78, 81, 83, 85, 86],
      schedule(ctx, out, t, i, r, beat) {
        const bar = this.bars[i % this.bars.length];
        const h = () => (r() - 0.5) * 0.02; // humanise timing
        piano(ctx, out, t + h(), bar.bass, 0.16, beat * 4);
        piano(ctx, out, t + h(), bar.bass + 12, 0.08, beat * 4);
        bar.chord.forEach((m) => piano(ctx, out, t + 0.02 + h(), m, 0.05, beat * 3.5));
        const arp = [0, 1, 2, 3, 2, 3, 1, 2];
        arp.forEach((k, j) => {
          const m = bar.chord[k] + 12;
          piano(ctx, out, t + j * beat * 0.5 + h(), m, 0.045 + r() * 0.03, beat * 0.9);
        });
        if (i % 2 === 1 || r() < 0.3) {
          const m = this.melody[Math.floor(r() * this.melody.length)];
          piano(ctx, out, t + beat * (2 + Math.floor(r() * 2)) + h(), m, 0.07, beat * 2);
        }
      }
    },
    {
      name: 'Traumklang',
      bpm: 60,
      volume: 0.95,
      // C: Cmaj7 – Am9 – Fmaj7 – G6, two bars each
      bars: [
        [48, 55, 59, 64, 67], [48, 55, 59, 64, 67],
        [45, 52, 59, 60, 64], [45, 52, 59, 60, 64],
        [41, 48, 57, 60, 64], [41, 48, 57, 60, 64],
        [43, 50, 59, 62, 64], [43, 50, 59, 62, 64]
      ],
      bells: [72, 74, 76, 79, 81, 84, 86, 88],
      schedule(ctx, out, t, i, r, beat) {
        const notes = this.bars[i % this.bars.length];
        if (i % 2 === 0) pad(ctx, out, t, notes, beat * 8, 0.16);
        const n = 1 + Math.floor(r() * 3);
        for (let k = 0; k < n; k++) {
          const at = t + beat * (Math.floor(r() * 8) / 2);
          bell(ctx, out, at, this.bells[Math.floor(r() * this.bells.length)], 0.05 + r() * 0.04);
        }
      }
    },
    {
      name: 'Lo-fi',
      bpm: 76,
      volume: 0.75,
      // F: Fmaj7 – Em7 – Dm7 – Cmaj7
      bars: [
        { bass: 41, chord: [57, 60, 64, 65] },
        { bass: 40, chord: [55, 59, 62, 64] },
        { bass: 38, chord: [53, 57, 60, 64] },
        { bass: 36, chord: [55, 59, 62, 64] }
      ],
      schedule(ctx, out, t, i, r, beat) {
        const bar = this.bars[i % this.bars.length];
        const sw = beat * 0.58; // swung eighth
        bar.chord.forEach((m) => epiano(ctx, out, t + r() * 0.015, m, 0.06, beat * 1.4));
        bar.chord.forEach((m) => epiano(ctx, out, t + beat + sw + r() * 0.015, m, 0.045, beat * 1.6));
        bass(ctx, out, t, bar.bass, 0.22, beat * 1.5);
        bass(ctx, out, t + beat * 2 + sw, bar.bass + (r() < 0.5 ? 7 : 12), 0.16, beat * 0.9);
        for (let b = 0; b < 4; b++) {
          hat(ctx, out, t + b * beat, 0.035 + r() * 0.01);
          hat(ctx, out, t + b * beat + sw, 0.02 + r() * 0.01);
        }
        if (i % 4 === 3) epiano(ctx, out, t + beat * 3, bar.chord[3] + 12, 0.05, beat);
      }
    }
  ];

  // ------------------------------------------------------------ player

  function create(ctx, destination, index) {
    const piece = PIECES[index];
    if (!piece) return null;
    const beat = 60 / piece.bpm;
    const barDur = beat * 4;
    const bus = makeBus(ctx, destination, piece.volume);
    let bar = 0;
    let next = 0;

    function scheduleUntil(until) {
      while (next < until) {
        piece.schedule(ctx, bus.input, next, bar, prng(1000 + bar), beat);
        bar += 1;
        next += barDur;
      }
    }

    return {
      name: piece.name,
      start(at, fadeIn = 3) {
        next = at;
        bus.master.gain.setValueAtTime(0.0001, at);
        bus.master.gain.exponentialRampToValueAtTime(piece.volume, at + fadeIn);
        scheduleUntil(at + 2);
      },
      scheduleUntil,
      setVolume(v, at, over = 0.4) {
        bus.master.gain.cancelScheduledValues(at);
        bus.master.gain.setValueAtTime(Math.max(0.0001, bus.master.gain.value), at);
        bus.master.gain.linearRampToValueAtTime(Math.max(0.0001, v * piece.volume), at + over);
      }
    };
  }

  window.BirthdayMusic = { create, names: PIECES.map((p) => (p ? p.name : 'Aus')) };
})();
