// One-pass byte-level E.164 phone normalizer for Node 22.
//
// Reads the only /input/<id>.in file and writes /output/<id>.out, one
// answer per input line: the E.164 form (+, calling code, national
// number) or INVALID. The whole input is read once into a Buffer and
// scanned byte by byte; no per-line strings, regexes or allocations.
// Digits of the current line collect in a reused typed array, answers
// are written straight into a preallocated output buffer, and the
// 46-row calling-code table is two flat typed arrays indexed by the
// numeric code, so a lookup is one array read.
//
// A line is read in the brief's seven steps, in order:
//   1. An extension tail (x / ext / ext. / extension / #, then blanks,
//      1-6 digits, blanks) is recognised at the first letter or # and
//      dropped; any other tail makes the line INVALID.
//   2. The number part holds digits, at most one + (never after a
//      digit) and noise (space, tab, - . / and brackets); anything
//      else, or no digit at all, is INVALID.
//   3. Prefix: + means code+national; else 00 and 011 are dropped;
//      else a leading 0 is INVALID; else exactly ten digits starting
//      2-9 are a North American number (+1 ...); else the digits are
//      code+national as if a + stood in front. Only one prefix.
//   4. The digits must begin with a calling code of the table.
//   5. One trunk 0 after the code is dropped where the table says so.
//   6. The national number must have a length the table allows, must
//      not begin with 0 (Italy +39 keeps its 0), and under +1 must
//      begin with 2-9.
//   7. The answer is +, the calling code and the national number.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

// Calling-code table, packed. Each entry is one byte:
//   bit 7 (128): the country has trunk prefix 0
//   bit 6 (64):  the national number may begin with 0 (Italy)
//   bits 0-5:    allowed national lengths, bit (length - 6)
// Codes of two digits index T2 by their value, codes of three digits
// index T3; a zero entry means the code is not in the table. No code
// in the table begins with another, so the first hit is the only hit.
const T2 = new Uint8Array(100);
const T3 = new Uint8Array(1000);
{
  // [code, packed info] for the 33 two-digit codes.
  const two = [
    [20, 128 | 28], // Egypt, 8-10
    [27, 128 | 8], // South Africa, 9
    [30, 16], // Greece, 10
    [31, 128 | 8], // Netherlands, 9
    [32, 128 | 12], // Belgium, 8-9
    [33, 128 | 8], // France, 9
    [34, 8], // Spain, 9
    [39, 64 | 63], // Italy, 6-11, keeps a leading 0
    [40, 128 | 8], // Romania, 9
    [41, 128 | 8], // Switzerland, 9
    [44, 128 | 24], // United Kingdom, 9-10
    [45, 4], // Denmark, 8
    [46, 128 | 14], // Sweden, 7-9
    [47, 4], // Norway, 8
    [48, 8], // Poland, 9
    [49, 128 | 63], // Germany, 6-11
    [51, 128 | 12], // Peru, 8-9
    [52, 16], // Mexico, 10
    [55, 128 | 48], // Brazil, 10-11
    [56, 8], // Chile, 9
    [60, 128 | 28], // Malaysia, 8-10
    [61, 128 | 8], // Australia, 9
    [64, 128 | 28], // New Zealand, 8-10
    [65, 4], // Singapore, 8
    [66, 128 | 12], // Thailand, 8-9
    [81, 128 | 24], // Japan, 9-10
    [82, 128 | 28], // South Korea, 8-10
    [84, 128 | 24], // Vietnam, 9-10
    [86, 128 | 48], // China, 10-11
    [90, 128 | 16], // Turkey, 10
    [91, 128 | 16], // India, 10
    [92, 128 | 24], // Pakistan, 9-10
    [94, 128 | 8], // Sri Lanka, 9
  ];
  for (let k = 0; k < two.length; k++) T2[two[k][0]] = two[k][1];
  // The 12 three-digit codes. Nigeria allows 8 and 10, not 9, so its
  // length mask has a hole: bits 2 and 4.
  const three = [
    [212, 128 | 8], // Morocco, 9
    [234, 128 | 20], // Nigeria, 8 or 10
    [254, 128 | 8], // Kenya, 9
    [351, 8], // Portugal, 9
    [353, 128 | 14], // Ireland, 7-9
    [380, 128 | 8], // Ukraine, 9
    [420, 8], // Czechia, 9
    [852, 4], // Hong Kong, 8
    [886, 128 | 12], // Taiwan, 8-9
    [966, 128 | 8], // Saudi Arabia, 9
    [971, 128 | 12], // United Arab Emirates, 8-9
    [972, 128 | 12], // Israel, 8-9
  ];
  for (let k = 0; k < three.length; k++) T3[three[k][0]] = three[k][1];
}
// The one one-digit code: +1, no trunk, national length 10.
const INFO_ONE = 16;

// Locate the single input file; argv paths exist only for local tests.
let inPath = process.argv[2];
let outPath = process.argv[3];
if (!inPath) {
  for (const name of readdirSync("/input")) {
    if (name.endsWith(".in")) {
      inPath = "/input/" + name;
      outPath = "/output/" + name.slice(0, -3) + ".out";
      break;
    }
  }
}

const buf = readFileSync(inPath);
const len = buf.length;
// Answers are shorter than the messy input lines in practice; the
// buffer grows (doubling) only if a test of mostly empty lines ever
// needs more room than the input itself.
let out = Buffer.allocUnsafe(len + 65536);
let op = 0;
const dig = new Uint8Array(72); // digit values 0-9 of the current line

let i = 0;
while (i < len) {
  let n = 0; // digits collected
  let plus = 0;
  let bad = 0;
  // Scan the number part until LF, an extension tail, or a character
  // that settles the line as INVALID.
  while (i < len) {
    const b = buf[i];
    if (b >= 48 && b <= 57) {
      if (n < 72) dig[n] = b - 48;
      n++;
      i++;
    } else if (b === 32 || b === 45) {
      i++; // space, hyphen: the commonest noise
    } else if (b === 10) {
      break; // LF ends the line
    } else if (b === 43) {
      // One +, and never with a digit before it.
      if (plus || n > 0) {
        bad = 1;
        break;
      }
      plus = 1;
      i++;
    } else if (
      b === 9 || b === 46 || b === 47 || b === 40 || b === 41
    ) {
      i++; // tab, dot, slash, brackets
    } else if (b === 13 && (i + 1 === len || buf[i + 1] === 10)) {
      i++; // the CR of a CR LF line end is not part of the line
      break;
    } else if (
      (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || b === 35
    ) {
      // Step 1: the first letter or # starts the tail, which must be
      // exactly an extension marker, blanks, 1-6 digits, blanks.
      let e = buf.indexOf(10, i);
      if (e === -1) e = len;
      let end = e;
      if (end > i && buf[end - 1] === 13) end--; // CR LF
      const c = b | 32; // fold letter case (# stays 35)
      let m = 0; // marker length
      if (b === 35 || c === 120) {
        m = 1; // # or x
      } else if (c === 101) {
        // e: extension (9), ext. (4) or ext (3), any letter case.
        if (
          i + 9 <= end &&
          (buf[i + 1] | 32) === 120 && (buf[i + 2] | 32) === 116 &&
          (buf[i + 3] | 32) === 101 && (buf[i + 4] | 32) === 110 &&
          (buf[i + 5] | 32) === 115 && (buf[i + 6] | 32) === 105 &&
          (buf[i + 7] | 32) === 111 && (buf[i + 8] | 32) === 110
        ) {
          m = 9;
        } else if (
          i + 3 <= end &&
          (buf[i + 1] | 32) === 120 && (buf[i + 2] | 32) === 116
        ) {
          m = i + 4 <= end && buf[i + 3] === 46 ? 4 : 3;
        }
      }
      if (m === 0) {
        bad = 1;
      } else {
        let p = i + m;
        while (p < end && (buf[p] === 32 || buf[p] === 9)) p++;
        let extDigits = 0;
        while (p < end && buf[p] >= 48 && buf[p] <= 57) {
          p++;
          extDigits++;
        }
        while (p < end && (buf[p] === 32 || buf[p] === 9)) p++;
        if (extDigits < 1 || extDigits > 6 || p !== end) bad = 1;
      }
      i = e; // the tail is dropped either way; the line is settled
      break;
    } else {
      bad = 1; // a character that is neither digit, +, nor noise
      break;
    }
  }
  if (bad) {
    // Skip whatever is left of the line.
    const e = buf.indexOf(10, i);
    i = e === -1 ? len : e;
  }

  // Decide the answer and write it.
  if (op + 24 > out.length) {
    const bigger = Buffer.allocUnsafe(out.length * 2);
    out.copy(bigger, 0, 0, op);
    out = bigger;
  }
  let done = 0;
  if (!bad && n > 0 && n <= 72) {
    // Step 3: the international prefix.
    let s = 0; // index in dig where code+national starts
    if (plus) {
      s = 0;
    } else if (dig[0] === 0) {
      if (n >= 2 && dig[1] === 0) s = 2; // 00
      else if (n >= 3 && dig[1] === 1 && dig[2] === 1) s = 3; // 011
      else s = -1; // a trunk 0 naming no country
    } else if (n === 10 && dig[0] >= 2) {
      // Ten bare digits are a North American number, even when they
      // begin with digits that are also a calling code (47 ...).
      out[op++] = 43; // +
      out[op++] = 49; // 1
      for (let k = 0; k < 10; k++) out[op++] = dig[k] + 48;
      out[op++] = 10;
      done = 1;
    }
    if (!done && s >= 0 && s < n) {
      // Step 4: the calling code.
      let codeLen = 0;
      let info = 0;
      if (dig[s] === 1) {
        codeLen = 1;
        info = INFO_ONE;
      } else if (s + 1 < n && (info = T2[dig[s] * 10 + dig[s + 1]]) !== 0) {
        codeLen = 2;
      } else if (
        s + 2 < n &&
        (info = T3[dig[s] * 100 + dig[s + 1] * 10 + dig[s + 2]]) !== 0
      ) {
        codeLen = 3;
      }
      if (codeLen > 0) {
        // Step 5: drop one trunk 0 where the table gives one.
        let ns = s + codeLen;
        if ((info & 128) !== 0 && ns < n && dig[ns] === 0) ns++;
        const natLen = n - ns;
        // Step 6: length, leading digit.
        if (
          natLen >= 6 && natLen <= 11 &&
          (info & (1 << (natLen - 6))) !== 0 &&
          (dig[ns] !== 0 || (info & 64) !== 0) &&
          (codeLen !== 1 || dig[ns] >= 2)
        ) {
          out[op++] = 43; // +
          for (let k = s; k < s + codeLen; k++) out[op++] = dig[k] + 48;
          for (let k = ns; k < n; k++) out[op++] = dig[k] + 48;
          out[op++] = 10;
          done = 1;
        }
      }
    }
  }
  if (!done) {
    // INVALID\n, written as bytes so no string is built.
    out[op++] = 73; out[op++] = 78; out[op++] = 86; out[op++] = 65;
    out[op++] = 76; out[op++] = 73; out[op++] = 68; out[op++] = 10;
  }
  if (i < len && buf[i] === 10) i++; // consume the LF
}

try {
  writeFileSync(outPath, out.subarray(0, op));
} catch {
  mkdirSync("/output", { recursive: true });
  writeFileSync(outPath, out.subarray(0, op));
}
