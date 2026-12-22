// A minimal MP4 file: one H.264 track, constant frame rate, index before the pictures (it plays while loading).
// samples: [{data: Uint8Array, key: boolean}] in display order; avcC: the encoder's description;
// colour: VideoColorSpace of the encoder, or null.
const text = s => Uint8Array.from(s, c => c.charCodeAt(0));
const u8 = (...v) => Uint8Array.from(v);
const u16 = (...v) => Uint8Array.from(v.flatMap(n => [n >> 8 & 255, n & 255]));
const u32 = (...v) => Uint8Array.from(v.flatMap(n => [n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255]));
const zeros = n => new Uint8Array(n);
function box(type, ...parts) {
  const size = parts.reduce((sum, p) => sum + p.length, 8), out = new Uint8Array(size);
  out.set(u32(size)); out.set(text(type), 4);
  let at = 8;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
const full = (type, flags, ...parts) => box(type, u32(flags), ...parts);
const matrix = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
// Code points of ISO 23091-2 for the names WebCodecs uses.
const primaries = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 };
const transfers = { bt709: 1, smpte170m: 6, linear: 8, "iec61966-2-1": 13, pq: 16, hlg: 18 };
const matrices = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, "bt2020-ncl": 9 };

export function muxMp4({ width, height, fps, avcC, samples, colour = null }) {
  const scale = Math.round(fps * 1000), count = samples.length, duration = count * 1000;
  const colr = colour?.primaries ? [box("colr", text("nclx"), u16(primaries[colour.primaries] ?? 2, transfers[colour.transfer] ?? 2, matrices[colour.matrix] ?? 2), u8(colour.fullRange ? 128 : 0))] : [];
  const avc1 = box("avc1", zeros(6), u16(1), zeros(16), u16(width, height), u32(0x480000, 0x480000, 0), u16(1), zeros(32), u16(24, 0xffff), box("avcC", avcC), ...colr);
  const keys = samples.flatMap((s, i) => s.key ? [i + 1] : []);
  const moov = offset => box("moov",
    full("mvhd", 0, u32(0, 0, scale, duration, 0x10000), u16(0x100), zeros(10), matrix, zeros(24), u32(2)),
    box("trak",
      full("tkhd", 3, u32(0, 0, 1, 0, duration), zeros(16), matrix, u32(width * 65536, height * 65536)),
      box("mdia",
        full("mdhd", 0, u32(0, 0, scale, duration), u16(0x55c4, 0)),
        full("hdlr", 0, u32(0), text("vide"), zeros(12), text("Sillage\0")),
        box("minf", full("vmhd", 1, zeros(8)), box("dinf", full("dref", 0, u32(1), full("url ", 1))),
          box("stbl",
            full("stsd", 0, u32(1), avc1),
            full("stts", 0, u32(1, count, 1000)),
            full("stss", 0, u32(keys.length, ...keys)),
            full("stsc", 0, u32(1, 1, count, 1)),
            full("stsz", 0, u32(0, count, ...samples.map(s => s.data.length))),
            full("stco", 0, u32(1, offset)))))));
  const head = box("ftyp", text("isom"), u32(0x200), text("isomiso2avc1mp41"));
  const offset = head.length + moov(0).length + 8, bytes = samples.reduce((sum, s) => sum + s.data.length, 8);
  return new Blob([head, moov(offset), u32(bytes), text("mdat"), ...samples.map(s => s.data)], { type: "video/mp4" });
}
