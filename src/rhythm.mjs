import { mediaCommand, probe } from "./highlights.mjs";

// 10 ms RMS onsets; estimate a stationary pulse, not a time signature.
export function pulse(samples, cuts = []) {
  const onset = [];
  let last = 0;
  for (let i = 0; i + 80 <= samples.length; i += 80) {
    let energy = 0;
    for (let j = i; j < i + 80; j++) energy += samples[j] ** 2;
    const rms = Math.sqrt(energy / 80);
    onset.push(Math.max(0, rms - last));
    last = rms;
  }
  const duration = onset.length / 100;
  if (cuts.some(t => !Number.isFinite(t) || t < 0 || t >= duration)) throw new Error("Cut outside analysis window");
  const none = { duration, bpm: null, suggestions: [] };
  if (duration < 4 || !onset.some(x => x > 16)) return none;
  let best = 0, period = 0;
  for (let lag = 33; lag <= 100; lag++) {
    let xy = 0, xx = 0, yy = 0;
    for (let i = lag; i < onset.length; i++) {
      const a = onset[i], b = onset[i-lag];
      xy += a*b; xx += a*a; yy += b*b;
    }
    const score = xy / (Math.sqrt(xx*yy) || 1);
    if (score > best + 0.015) { best = score; period = lag; }
  }
  if (best < 0.25) return none;
  const bins = Array(period).fill(0);
  onset.forEach((v,i) => { bins[i % period] += v; });
  const phase = bins.indexOf(Math.max(...bins));
  const hits = onset.filter((v,i) => i % period === phase && v > 16).length;
  if (hits < 4 || hits < 0.35 * onset.length / period) return none;
  const suggestions = cuts.map(cut => {
    const beat = (phase + period * Math.round((100*cut-phase)/period)) / 100;
    return { cut, beat: beat >= 0 && beat < duration ? beat : null };
  });
  return { duration, bpm: +(6000/period).toFixed(2), phase: phase/100, correlation: +best.toFixed(3), suggestions };
}

export async function analyzeRhythm({ music, cuts, seconds = 60 }) {
  const m = await probe(music);
  if (!m.audio) throw new Error("No audio stream");
  const pcm = await mediaCommand("ffmpeg", ["-nostdin", "-protocol_whitelist", "file", "-i", m.path,
    "-t", String(seconds), "-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1"]);
  return pulse(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length/2), cuts);
}
