'use strict';
// Zero-dependency Protobuf wire encoder & decoder for Node.js v16+

function encodeVarint(val) {
  var n = typeof val === 'bigint' ? val : BigInt(val);
  if (n < 0n) n = BigInt.asUintN(64, n);
  var out = [];
  while (n > 0x7fn) {
    out.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  out.push(Number(n));
  return Buffer.from(out);
}

function encodeZigZag32(v) {
  var n = v | 0;
  return ((n << 1) ^ (n >> 31)) >>> 0;
}

function decodeZigZag32(u) {
  var n = Number(u) >>> 0;
  return (n >>> 1) ^ -(n & 1);
}

function tag(fieldNum, wireType) {
  return encodeVarint((fieldNum << 3) | wireType);
}

function fVarint(fieldNum, val) {
  if (val === undefined || val === null) return Buffer.alloc(0);
  return Buffer.concat([tag(fieldNum, 0), encodeVarint(val)]);
}

function fBool(fieldNum, val) {
  if (!val) return Buffer.alloc(0);
  return Buffer.concat([tag(fieldNum, 0), Buffer.from([1])]);
}

function fBoolAlways(fieldNum, val) {
  return Buffer.concat([tag(fieldNum, 0), Buffer.from([val ? 1 : 0])]);
}

function fBytes(fieldNum, buf) {
  if (!buf || !buf.length) return Buffer.alloc(0);
  var b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  return Buffer.concat([tag(fieldNum, 2), encodeVarint(b.length), b]);
}

function fBytesAlways(fieldNum, buf) {
  var b = buf ? (Buffer.isBuffer(buf) ? buf : Buffer.from(buf)) : Buffer.alloc(0);
  return Buffer.concat([tag(fieldNum, 2), encodeVarint(b.length), b]);
}

function fString(fieldNum, str) {
  if (str === undefined || str === null || str === '') return Buffer.alloc(0);
  var b = Buffer.from(String(str), 'utf8');
  return Buffer.concat([tag(fieldNum, 2), encodeVarint(b.length), b]);
}

function fDouble(fieldNum, val) {
  if (val === undefined || val === null || val === 0) return Buffer.alloc(0);
  var b = Buffer.alloc(8);
  b.writeDoubleLE(Number(val), 0);
  return Buffer.concat([tag(fieldNum, 1), b]);
}

function fFloat(fieldNum, val) {
  if (val === undefined || val === null) return Buffer.alloc(0);
  var b = Buffer.alloc(4);
  b.writeFloatLE(Number(val), 0);
  return Buffer.concat([tag(fieldNum, 5), b]);
}

function fMapSS(fieldNum, obj) {
  if (!obj || typeof obj !== 'object') return Buffer.alloc(0);
  var parts = [];
  var keys = Object.keys(obj);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var v = obj[k];
    if (v === undefined || v === null) continue;
    var entry = Buffer.concat([fString(1, k), fString(2, String(v))]);
    parts.push(fBytesAlways(fieldNum, entry));
  }
  return Buffer.concat(parts);
}

function fRepeatedStr(fieldNum, arr) {
  if (!Array.isArray(arr) || !arr.length) return Buffer.alloc(0);
  var parts = [];
  for (var i = 0; i < arr.length; i++) {
    parts.push(fString(fieldNum, arr[i]));
  }
  return Buffer.concat(parts);
}

function fRepeatedBytes(fieldNum, arr) {
  if (!Array.isArray(arr) || !arr.length) return Buffer.alloc(0);
  var parts = [];
  for (var i = 0; i < arr.length; i++) {
    parts.push(fBytesAlways(fieldNum, arr[i]));
  }
  return Buffer.concat(parts);
}

function decodeFields(buf) {
  var b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  var pos = 0;
  var len = b.length;
  var fields = [];

  function readVarint() {
    var result = 0n;
    var shift = 0n;
    while (pos < len) {
      var byte = b[pos++];
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7n;
      if (shift > 70n) throw new Error('protobuf varint overflow');
    }
    throw new Error('protobuf truncated varint');
  }

  while (pos < len) {
    var key = Number(readVarint());
    var fieldNum = key >>> 3;
    var wireType = key & 7;
    if (wireType === 0) {
      fields.push({ f: fieldNum, w: 0, v: readVarint() });
    } else if (wireType === 1) {
      if (pos + 8 > len) throw new Error('protobuf truncated fixed64');
      fields.push({ f: fieldNum, w: 1, v: b.slice(pos, pos + 8) });
      pos += 8;
    } else if (wireType === 2) {
      var sz = Number(readVarint());
      if (pos + sz > len) throw new Error('protobuf truncated bytes');
      fields.push({ f: fieldNum, w: 2, v: b.slice(pos, pos + sz) });
      pos += sz;
    } else if (wireType === 5) {
      if (pos + 4 > len) throw new Error('protobuf truncated fixed32');
      fields.push({ f: fieldNum, w: 5, v: b.slice(pos, pos + 4) });
      pos += 4;
    } else {
      throw new Error('protobuf unsupported wireType ' + wireType);
    }
  }
  return fields;
}

function first(fields, num) {
  for (var i = 0; i < fields.length; i++) if (fields[i].f === num) return fields[i];
  return null;
}

function all(fields, num) {
  var out = [];
  for (var i = 0; i < fields.length; i++) if (fields[i].f === num) out.push(fields[i]);
  return out;
}

function getStr(fields, num, def) {
  var x = first(fields, num);
  return x && x.w === 2 ? x.v.toString('utf8') : (def || '');
}

function getBytes(fields, num) {
  var x = first(fields, num);
  return x && x.w === 2 ? x.v : null;
}

function getNum(fields, num, def) {
  var x = first(fields, num);
  return x && x.w === 0 ? Number(x.v) : (def || 0);
}

function getSInt32(fields, num, def) {
  var x = first(fields, num);
  return x && x.w === 0 ? decodeZigZag32(x.v) : (def || 0);
}

function getBool(fields, num, def) {
  var x = first(fields, num);
  return x && x.w === 0 ? x.v !== 0n : !!def;
}

function getDouble(fields, num, def) {
  var x = first(fields, num);
  return x && x.w === 1 ? x.v.readDoubleLE(0) : (def || 0);
}

function getMapSS(fields, num) {
  var out = {};
  var list = all(fields, num);
  for (var i = 0; i < list.length; i++) {
    if (list[i].w !== 2) continue;
    var ef = decodeFields(list[i].v);
    var k = getStr(ef, 1, '');
    var v = getStr(ef, 2, '');
    if (k) out[k] = v;
  }
  return out;
}

module.exports = {
  encodeVarint: encodeVarint,
  encodeZigZag32: encodeZigZag32,
  decodeZigZag32: decodeZigZag32,
  fVarint: fVarint,
  fBool: fBool,
  fBoolAlways: fBoolAlways,
  fBytes: fBytes,
  fBytesAlways: fBytesAlways,
  fString: fString,
  fDouble: fDouble,
  fFloat: fFloat,
  fMapSS: fMapSS,
  fRepeatedStr: fRepeatedStr,
  fRepeatedBytes: fRepeatedBytes,
  decodeFields: decodeFields,
  first: first,
  all: all,
  getStr: getStr,
  getBytes: getBytes,
  getNum: getNum,
  getSInt32: getSInt32,
  getBool: getBool,
  getDouble: getDouble,
  getMapSS: getMapSS
};
