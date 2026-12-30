/**
 * Verify an export against the export dialog's readback.
 *
 * The readback alone is not evidence. Measured on 6.0.9: a row can read `25.00`
 * while the encoder would have written 50 (that is exactly the `Rahmen` trap), and
 * the two ProRes variants are indistinguishable in the panel — `ProRes 422` reads
 * the same as `ProRes 422LT`. The produced file is the only witness, so
 * `runExport({ verify: true })` probes it with ffprobe and compares.
 *
 * `compareExport` and the two label parsers are pure (settings + probe in, checks
 * out), so the logic is unit tested without Studio, ffprobe or a file on disk.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { existsSync, openSync, closeSync, fstatSync, readSync } from "node:fs";

// Fast-start files can advertise the full timeline before mdat has arrived.
// Only report a provable extent overrun. Unknown layouts, open-ended boxes
// and the scan limit are NOT evidence of either completeness or damage.
export function boxOverrun(file) {
  return inspectBoxes(file).truncation;
}

export function inspectBoxes(file) {
  let fragmented = false;
  let fd;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size;
    const header = Buffer.alloc(16);
    let offset = 0;
    for (let i = 0; i < 4096 && offset + 8 <= size; i++) {
      const read = readSync(fd, header, 0, 16, offset);
      if (read < 8) break;
      const box = header.toString('latin1', 4, 8);
      if (!i && box !== 'ftyp') break;
      const short = header.readUInt32BE();
      if (!short || (short === 1 && read < 16)) break;
      const length = short === 1 ? header.readBigUInt64BE(8) : BigInt(short);
      if (length < (short === 1 ? 16n : 8n)) break;
      const missing = length - BigInt(size - offset);
      if (missing > 0n) return { fragmented, truncation: { box, offset, missingBytes: missing <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(missing) : missing.toString() } };
      if (box === 'moof') fragmented = true;
      offset += Number(length);
    }
  } catch { /* Leave file access errors to the existing probe. */ }
  finally { if (fd !== undefined) closeSync(fd); }
  return { fragmented, truncation: null };
}

const RATE_TOLERANCE = 0.02;

const DEFAULT_FFPROBE = "ffprobe"; // checked on PATH by doctor

/**
 * The row's value -> a rate, or null.
 *
 * Deliberately strict: only a bare number counts ("25.00", "25,00", "50 fps").
 * A preset label must NOT yield a rate even when it spells one out — the list
 * header reads `Quellbild-Framerate übernehmen - 50.00`, and treating that as a
 * promise of 50 fps would turn "the file is 25 fps" into a passing check on a
 * 50 fps source. A preset means "whatever the source was", which is reported as
 * unverifiable instead.
 */
export function parseRate(label) {
  if (label === null || label === undefined) return null;
  const m = String(label).trim().match(/^(\d+(?:[.,]\d+)?)\s*(?:fps)?$/i);
  if (!m) return null;
  const v = Number(m[1].replace(",", "."));
  return Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * "1080P - 1080 x 1920" -> { width: 1080, height: 1920 }
 *
 * `Benutzerdefiniert` (and any label without a "W x H") returns null: the dialog
 * does not say which resolution that is, so there is nothing to compare.
 */
export function parseResolution(label) {
  const m = String(label ?? "").match(/(\d{2,5})\s*[x×]\s*(\d{2,5})/);
  if (!m) return null;
  return { width: Number(m[1]), height: Number(m[2]) };
}

/**
 * The dialog's `Kodierung` -> what the file must show.
 *
 * The ProRes tag is the reason this module exists: `ProRes 422` and `ProRes 422LT`
 * both render as `ProRes` in the panel, but the file's codec tag separates them
 * (`apcn` vs `apcs`) — which is how the sweep's "the panel cannot tell the two
 * variants apart" got a second witness.
 */
export function expectedCodec(label) {
  const s = String(label ?? "").trim();
  if (!s) return null;
  if (/h\.?\s*265|hevc/i.test(s)) return { codec: "hevc", ext: ".mp4", name: "H.265" };
  if (/h\.?\s*264/i.test(s)) return { codec: "h264", ext: ".mp4", name: "H.264" };
  if (/prores/i.test(s)) {
    const tag = /lt/i.test(s) ? "apcs" : "apcn";
    return { codec: "prores", tag, ext: ".mov", name: /lt/i.test(s) ? "ProRes 422LT" : "ProRes 422" };
  }
  return null;
}

/**
 * Compare a dialog readback with an ffprobe of the produced file.
 *
 * Returns `checks` (things the dialog promised and the file must show),
 * `unverifiable` (things the dialog does not promise in comparable form — say
 * so instead of passing them) and `info` (what the file actually is).
 */
export function compareExport(settings, probe) {
  const s = settings ?? {};
  const checks = [];
  const unverifiable = [];
  if (!probe) {
    return {
      ok: null,
      checks: [],
      unverifiable: [{ name: "probe", reason: "the file could not be probed — nothing to compare" }],
      info: null,
    };
  }

  const rate = parseRate(s.Rahmen);
  if (rate === null) {
    unverifiable.push({
      name: "rate",
      want: s.Rahmen ?? null,
      reason: "the dialog follows the source framerate — the file's rate is whatever the source was",
    });
  } else {
    const got = probe.fps;
    checks.push({
      name: "rate",
      want: `${rate} fps`,
      got: got === null || got === undefined ? null : `${got} fps`,
      ok: got !== null && got !== undefined && Math.abs(got - rate) < RATE_TOLERANCE,
    });
  }

  const res = parseResolution(s.Auflösung);
  if (!res) {
    unverifiable.push({
      name: "resolution",
      want: s.Auflösung ?? null,
      reason: "the dialog does not name a pixel size here (a preset or Benutzerdefiniert)",
    });
  } else {
    checks.push({
      name: "resolution",
      want: `${res.width}x${res.height}`,
      got: `${probe.width}x${probe.height}`,
      ok: probe.width === res.width && probe.height === res.height,
    });
  }

  const want = expectedCodec(s.Kodierung);
  if (!want) {
    unverifiable.push({ name: "codec", want: s.Kodierung ?? null, reason: "no mapping from this label to a codec" });
  } else {
    checks.push({
      name: "codec",
      want: want.name,
      got: probe.codec ?? null,
      ok: probe.codec === want.codec,
    });
    if (want.tag) {
      checks.push({
        name: "codec-tag",
        want: `${want.name} (${want.tag})`,
        got: probe.codecTag ?? null,
        ok: probe.codecTag === want.tag,
      });
    }
    const ext = path.extname(probe.file ?? "").toLowerCase();
    checks.push({
      name: "container",
      want: want.ext,
      got: ext || "(no extension)",
      ok: ext === want.ext,
    });
  }

  unverifiable.push({
    name: "bitrate",
    want: s.Bitrate ?? null,
    reason: "the row offers no number to compare against (a custom rate would need its own field)",
  });

  return {
    ok: checks.length ? checks.every((c) => c.ok) : null,
    checks,
    unverifiable,
    info: {
      file: probe.file,
      codec: probe.codec,
      codecTag: probe.codecTag,
      width: probe.width,
      height: probe.height,
      fps: probe.fps,
      frames: probe.frames,
      duration: probe.duration,
      bitRate: probe.bitRate,
      hasAudio: probe.hasAudio,
    },
  };
}


/**
 * ffprobe a produced file into the shape `compareExport` wants.
 *
 * `retries` because a file whose *size* stopped growing can still be held open by
 * the muxer for a moment — the first attempt there fails on a lock, not on the
 * file. Returns null (never throws) when the file cannot be read at all, since a
 * missing probe is a reported unknown, not a crash.
 */
export function probeMedia(file, { ffprobe = DEFAULT_FFPROBE, retries = 2, sleepMs = 700, timeout = 120000 } = {}) {
  if (!file || !existsSync(file)) return null;
  for (let attempt = 0; ; attempt++) {
    try {
      const raw = execFileSync(
        ffprobe,
        [
          "-v",
          "error",
          "-show_entries",
          "stream=codec_type,codec_name,codec_tag_string,width,height,r_frame_rate,avg_frame_rate,nb_frames,start_time,duration,bit_rate,pix_fmt,color_transfer,color_primaries,color_space,channels,sample_rate:stream_disposition=attached_pic:stream_side_data=side_data_type",
          "-show_entries",
          "format=format_name,duration,bit_rate",
          "-of",
          "json",
          file,
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true, timeout },
      );
      const info = JSON.parse(raw);
      const streams = info.streams ?? [];
      const v = streams.find((x) => x.codec_type === "video" && !x.disposition?.attached_pic);
      if (!v) return null;
      const ratio = (r) => {
        const [num, den] = String(r ?? "0/1").split("/").map(Number);
        const val = den ? num / den : NaN;
        return Number.isFinite(val) && val > 0 ? val : null;
      };
      const avg = ratio(v.avg_frame_rate);
      const rFps = ratio(v.r_frame_rate);
      const duration = Number(v.duration ?? info.format?.duration ?? 0) || null;
      const fps = avg ?? rFps;
      // Studio's own frame count tracks duration*fps; fall back to the container's.
      const frames =
        (duration && fps ? Math.round(duration * fps) : null) ?? (v.nb_frames ? Number(v.nb_frames) : null);
      return {
        file,
        codec: v.codec_name ?? null,
        codecTag: v.codec_tag_string && v.codec_tag_string !== "[0][0][0][0]" ? v.codec_tag_string : null,
        width: v.width ?? null,
        height: v.height ?? null,
        fps,
        rFps,
        frames,
        duration,
        bitRate: Number(v.bit_rate ?? info.format?.bit_rate ?? 0) || null,
        container: info.format?.format_name ?? null,
        hasAudio: streams.some((x) => x.codec_type === "audio"),
        audioBounds: audioBounds(v, streams.find(x => x.codec_type === 'audio')),
        audio: streams.filter(x => x.codec_type === 'audio').map(x => ({ codec:x.codec_name, channels:x.channels, sampleRate:Number(x.sample_rate) || null })),
        color: { pixelFormat:v.pix_fmt ?? null, transfer:v.color_transfer ?? null,
          primaries:v.color_primaries ?? null, matrix:v.color_space ?? null,
          dolbyVisionConfigSeen:(v.side_data_list ?? []).some(x => /DOVI configuration/i.test(x.side_data_type)) },
      };
    } catch {
      if (attempt >= retries) return null;
      // Sync pause (no busy-wait, no async here): the muxer may still hold the file.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, sleepMs);
    }
  }
}

// Container duration can conceal early audio endings. Use only stream timing.
export function audioBounds(video, audio) {
  if (!audio || !video) return null;
  const fields = [video.start_time, video.duration, audio.start_time, audio.duration];
  if (fields.some(x => !['number','string'].includes(typeof x) || !String(x).trim())) return null;
  const [v, vd, a, ad] = fields.map(Number);
  if (![v,vd,a,ad].every(Number.isFinite) || vd <= 0 || ad <= 0) return null;
  const ms = x => Math.round(x * 1e6) / 1000 || 0;
  return { startDeltaMs: ms(a-v), endDeltaMs: ms(a-v+ad-vd) };
}
