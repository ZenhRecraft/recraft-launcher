"use strict";

/**
 * Lecteur/écrivain NBT minimal (big-endian, NON compressé) — suffisant pour
 * `servers.dat` (liste des serveurs multijoueur de Minecraft).
 *
 * Représentation JS d'un tag : { type, value }.
 *  - Compound (10)  : value = [ { name, type, value }, ... ]
 *  - List (9)       : value = { type: <typeDesElements>, items: [ value, ... ] }
 *  - String (8)     : value = string
 *  - Byte/Short/Int : value = number ; Long (4) : value = BigInt
 *  - Float/Double   : value = number
 *  - ByteArray/IntArray/LongArray : value = number[]/BigInt[]
 *
 * On préserve tous les types pour pouvoir relire puis réécrire sans perte.
 */

const T = {
  END: 0, BYTE: 1, SHORT: 2, INT: 3, LONG: 4, FLOAT: 5, DOUBLE: 6,
  BYTE_ARRAY: 7, STRING: 8, LIST: 9, COMPOUND: 10, INT_ARRAY: 11, LONG_ARRAY: 12,
};

/* ------------------------------- Lecture --------------------------------- */
class Reader {
  constructor(buf) { this.buf = buf; this.off = 0; }
  u8() { return this.buf.readUInt8(this.off++); }
  i8() { const v = this.buf.readInt8(this.off); this.off += 1; return v; }
  i16() { const v = this.buf.readInt16BE(this.off); this.off += 2; return v; }
  i32() { const v = this.buf.readInt32BE(this.off); this.off += 4; return v; }
  i64() { const v = this.buf.readBigInt64BE(this.off); this.off += 8; return v; }
  f32() { const v = this.buf.readFloatBE(this.off); this.off += 4; return v; }
  f64() { const v = this.buf.readDoubleBE(this.off); this.off += 8; return v; }
  str() {
    const len = this.buf.readUInt16BE(this.off); this.off += 2;
    const s = this.buf.toString("utf8", this.off, this.off + len); this.off += len; return s;
  }
  payload(type) {
    switch (type) {
      case T.BYTE: return this.i8();
      case T.SHORT: return this.i16();
      case T.INT: return this.i32();
      case T.LONG: return this.i64();
      case T.FLOAT: return this.f32();
      case T.DOUBLE: return this.f64();
      case T.STRING: return this.str();
      case T.BYTE_ARRAY: { const n = this.i32(); const a = []; for (let i = 0; i < n; i++) a.push(this.i8()); return a; }
      case T.INT_ARRAY: { const n = this.i32(); const a = []; for (let i = 0; i < n; i++) a.push(this.i32()); return a; }
      case T.LONG_ARRAY: { const n = this.i32(); const a = []; for (let i = 0; i < n; i++) a.push(this.i64()); return a; }
      case T.LIST: {
        const elemType = this.u8(); const n = this.i32(); const items = [];
        for (let i = 0; i < n; i++) items.push(this.payload(elemType));
        return { type: elemType, items };
      }
      case T.COMPOUND: {
        const out = [];
        for (;;) {
          const tt = this.u8();
          if (tt === T.END) break;
          const name = this.str();
          out.push({ name, type: tt, value: this.payload(tt) });
        }
        return out;
      }
      default: throw new Error("NBT: type inconnu " + type);
    }
  }
}

/** Parse un buffer NBT non compressé -> { name, type, value } racine. */
function parse(buf) {
  const r = new Reader(buf);
  const type = r.u8();
  if (type === T.END) return { name: "", type: T.COMPOUND, value: [] };
  const name = r.str();
  return { name, type, value: r.payload(type) };
}

/* ------------------------------ Écriture --------------------------------- */
class Writer {
  constructor() { this.chunks = []; }
  u8(v) { const b = Buffer.alloc(1); b.writeUInt8(v & 0xff, 0); this.chunks.push(b); }
  i16(v) { const b = Buffer.alloc(2); b.writeInt16BE(v, 0); this.chunks.push(b); }
  i32(v) { const b = Buffer.alloc(4); b.writeInt32BE(v, 0); this.chunks.push(b); }
  i64(v) { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(v), 0); this.chunks.push(b); }
  f32(v) { const b = Buffer.alloc(4); b.writeFloatBE(v, 0); this.chunks.push(b); }
  f64(v) { const b = Buffer.alloc(8); b.writeDoubleBE(v, 0); this.chunks.push(b); }
  str(s) {
    const sb = Buffer.from(s, "utf8");
    const len = Buffer.alloc(2); len.writeUInt16BE(sb.length, 0);
    this.chunks.push(len, sb);
  }
  payload(type, value) {
    switch (type) {
      case T.BYTE: this.u8(value < 0 ? value & 0xff : value); break;
      case T.SHORT: this.i16(value); break;
      case T.INT: this.i32(value); break;
      case T.LONG: this.i64(value); break;
      case T.FLOAT: this.f32(value); break;
      case T.DOUBLE: this.f64(value); break;
      case T.STRING: this.str(value); break;
      case T.BYTE_ARRAY: this.i32(value.length); for (const v of value) this.u8(v < 0 ? v & 0xff : v); break;
      case T.INT_ARRAY: this.i32(value.length); for (const v of value) this.i32(v); break;
      case T.LONG_ARRAY: this.i32(value.length); for (const v of value) this.i64(v); break;
      case T.LIST: {
        const elemType = value.items.length ? value.type : (value.type || T.END);
        this.u8(elemType); this.i32(value.items.length);
        for (const item of value.items) this.payload(elemType, item);
        break;
      }
      case T.COMPOUND:
        for (const tag of value) { this.u8(tag.type); this.str(tag.name); this.payload(tag.type, tag.value); }
        this.u8(T.END);
        break;
      default: throw new Error("NBT: type inconnu " + type);
    }
  }
}

/** Sérialise un tag racine -> Buffer NBT non compressé. */
function write(root) {
  const w = new Writer();
  w.u8(root.type);
  w.str(root.name || "");
  w.payload(root.type, root.value);
  return Buffer.concat(w.chunks);
}

module.exports = { parse, write, T };
