/**
 * 闪卡小助手（ZY）—— 极简 MessagePack 解码器
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 *
 * 只服务于 `storage/riff/<deckID>.cards` 这一种输入，不是通用实现：
 * 支持 map / array / str / uint / int / float / bool / nil / bin / ext（含 timestamp），
 * 其余类型直接抛错，由调用方降级（宁可不处理，也不要用错位的数据去重置卡片）。
 *
 * 时间戳按 msgpack 规范解成**毫秒**：ext type -1，长度 4 / 8 / 12。
 * 8 字节格式是 `(nano << 34) | sec`，拆位时用 hi/lo 两个 32 位整数算，
 * 不能拼成 64 位 Number（会超过 2^53 丢精度，秒数会错）。
 */
module.exports = {
    /** Uint8Array → JS 值。map 解成普通对象，二进制解成 Uint8Array */
    decode: function (buf) {
        var dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        var pos = 0;
        var len = buf.byteLength;

        function need(n) {
            if (pos + n > len) throw new Error("[fqa-msgpack] 数据截断 @" + pos);
        }
        function u8() { need(1); return dv.getUint8(pos++); }
        function u16() { need(2); var v = dv.getUint16(pos); pos += 2; return v; }
        function u32() { need(4); var v = dv.getUint32(pos); pos += 4; return v; }
        function str(n) {
            need(n);
            var s = "";
            // 逐段解码，避免大文件一次性构造超长字符串
            var CHUNK = 8192;
            for (var i = 0; i < n; i += CHUNK) {
                var end = Math.min(n, i + CHUNK);
                s += String.fromCharCode.apply(null, buf.subarray(pos + i, pos + end));
            }
            pos += n;
            return decodeURIComponent(escape(s));
        }
        function ts(n) {
            need(n);
            var start = pos;
            pos += n;
            if (n === 4) return dv.getUint32(start) * 1000;                 // 秒
            if (n === 8) {
                var hi = dv.getUint32(start);
                var lo = dv.getUint32(start + 4);
                var sec = ((hi & 3) * 4294967296) + lo;                     // 低 34 位
                var nano = hi >>> 2;                                        // 高 30 位
                return sec * 1000 + Math.floor(nano / 1e6);
            }
            if (n === 12) {
                var nano2 = dv.getUint32(start);
                var hi2 = dv.getInt32(start + 4);
                var lo2 = dv.getUint32(start + 8);
                return (hi2 * 4294967296 + lo2) * 1000 + Math.floor(nano2 / 1e6);
            }
            return 0;
        }
        function value() {
            var c = u8();
            if (c <= 0x7f) return c;
            if (c >= 0xe0) return c - 0x100;
            if (c >= 0x80 && c <= 0x8f) return map(c & 0x0f);
            if (c >= 0x90 && c <= 0x9f) return arr(c & 0x0f);
            if (c >= 0xa0 && c <= 0xbf) return str(c & 0x1f);
            switch (c) {
                case 0xc0: return null;
                case 0xc2: return false;
                case 0xc3: return true;
                case 0xc4: return bin(u8());
                case 0xc5: return bin(u16());
                case 0xc6: return bin(u32());
                case 0xc7: return ext(u8());
                case 0xc8: return ext(u16());
                case 0xc9: return ext(u32());
                case 0xca: need(4); var f32 = dv.getFloat32(pos); pos += 4; return f32;
                case 0xcb: need(8); var f64 = dv.getFloat64(pos); pos += 8; return f64;
                case 0xcc: return u8();
                case 0xcd: return u16();
                case 0xce: return u32();
                case 0xcf: {
                    var h = u32(), l = u32();
                    return h * 4294967296 + l;
                }
                case 0xd0: need(1); var i8 = dv.getInt8(pos); pos += 1; return i8;
                case 0xd1: need(2); var i16 = dv.getInt16(pos); pos += 2; return i16;
                case 0xd2: need(4); var i32 = dv.getInt32(pos); pos += 4; return i32;
                case 0xd3: {
                    var h2 = u32(), l2 = u32();
                    return h2 * 4294967296 + l2;
                }
                case 0xd4: return extData(1);
                case 0xd5: return extData(2);
                case 0xd6: return extData(4);
                case 0xd7: return extData(8);
                case 0xd8: return extData(16);
                case 0xd9: return str(u8());
                case 0xda: return str(u16());
                case 0xdb: return str(u32());
                case 0xdc: return arr(u16());
                case 0xdd: return arr(u32());
                case 0xde: return map(u16());
                case 0xdf: return map(u32());
            }
            throw new Error("[fqa-msgpack] 不支持的字节 0x" + c.toString(16) + " @" + (pos - 1));
        }
        function map(n) {
            var o = {};
            for (var i = 0; i < n; i++) {
                var k = value();
                o[typeof k === "string" ? k : String(k)] = value();
            }
            return o;
        }
        function arr(n) {
            var a = new Array(n);
            for (var i = 0; i < n; i++) a[i] = value();
            return a;
        }
        function bin(n) {
            need(n);
            var b = buf.subarray(pos, pos + n);
            pos += n;
            return b;
        }
        function ext(n) {
            var type = u8();
            return extBody(type, n);
        }
        function extData(n) {
            var type = u8();
            return extBody(type, n);
        }
        function extBody(type, n) {
            // type -1（0xff）是 msgpack 标准 timestamp；其余扩展类型这里用不到
            if (type === 0xff) return ts(n);
            return bin(n);
        }

        var v = value();
        if (pos !== len) throw new Error("[fqa-msgpack] 尾部有 " + (len - pos) + " 字节未消费");
        return v;
    }
};
