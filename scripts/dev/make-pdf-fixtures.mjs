#!/usr/bin/env node
// Writes the PDF fixtures of the job-offer tests (task 21, docs/06-security-and-abuse.md §13) to
// packages/service/test/fixtures/pdf/, or to <dir> when given. Development only: a minimal PDF
// writer over node:crypto and node:zlib, with no dependency, so every fixture is reproducible
// byte for byte. `README.md` next to the fixtures says what each one is and how it was made.
//
//   node scripts/dev/make-pdf-fixtures.mjs [<dir>]
//
// The encrypted fixtures use the standard security handler, revision 2 (RC4, 40-bit key,
// ISO 32000-1 §7.6.3, algorithms 2, 3 and 4): one with a user password, which pdf.js cannot open
// without it, and one with an owner password only, which opens with the empty user password and
// must still be refused.

import { createCipheriv, createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEFAULT_DIR = join(ROOT, "packages", "service", "test", "fixtures", "pdf");

/** Marker that tests look for in extracted text, in logs and in what reaches the state store. */
export const OFFER_MARKER = "ZEBRAQUILL7731";

const OFFER_LINES_PAGE_1 = [
  "Senior Backend Engineer (TypeScript)",
  `Reference ${OFFER_MARKER}`,
  "Paris or remote within the European Union.",
  "We build a payments platform used by small businesses across Europe.",
  "Requirements:",
  "- Five or more years of experience with Node.js and TypeScript in production.",
  "- Solid knowledge of PostgreSQL, schema design and query tuning.",
  "- Experience designing HTTP APIs and event-driven services.",
];
const OFFER_LINES_PAGE_2 = [
  "Nice to have:",
  "- Experience with Rust or Go.",
  "- Operating Kubernetes clusters in production.",
  "What we offer: a small team, a four-day week and a yearly learning budget.",
  "Apply with a short note about a system you are proud of.",
];

const LATIN1 = "latin1";

function bytes(text) {
  return Buffer.from(text, LATIN1);
}

/** A PDF literal string: `(`, `)` and `\` escaped. */
function literal(text) {
  return `(${text.replace(/[\\()]/g, (c) => `\\${c}`)})`;
}

/** A content stream that writes `lines` top-down with the font F1. */
function textContent(lines) {
  const body = lines.map((line, i) => `${i === 0 ? "" : "T* "}${literal(line)} Tj`).join("\n");
  return `BT\n/F1 11 Tf\n14 TL\n72 760 Td\n${body}\nET\n`;
}

const HELVETICA =
  "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";

/**
 * Serialises a document. `objects[i]` is object `i + 1`: a string (the object's body) or
 * `{ dict, stream }` (a stream object whose `/Length` is added). `encrypt(num, data)` encrypts a
 * stream's data for object `num`; `trailer` adds entries to the trailer dictionary.
 */
function serialise(objects, { trailer = "", encrypt } = {}) {
  const parts = [bytes("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n")];
  let offset = parts[0].length;
  const offsets = [];
  objects.forEach((object, index) => {
    const num = index + 1;
    offsets.push(offset);
    let chunk;
    if (typeof object === "string") {
      chunk = bytes(`${num} 0 obj\n${object}\nendobj\n`);
    } else {
      const data = encrypt === undefined ? object.stream : encrypt(num, object.stream);
      const dict = object.dict.replace(/>>\s*$/, `/Length ${data.length} >>`);
      chunk = Buffer.concat([
        bytes(`${num} 0 obj\n${dict}\nstream\n`),
        data,
        bytes("\nendstream\nendobj\n"),
      ]);
    }
    parts.push(chunk);
    offset += chunk.length;
  });
  const size = objects.length + 1;
  const xref = [
    `xref\n0 ${size}\n`,
    "0000000000 65535 f \n",
    ...offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`),
  ].join("");
  parts.push(
    bytes(
      `${xref}trailer\n<< /Size ${size} /Root 1 0 R ${trailer}>>\nstartxref\n${offset}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(parts);
}

/**
 * A document of text pages: catalog (1), pages (2), font (3), then a page and its content per
 * entry of `pages` (each an array of lines). `extraPageEntries` goes into every page dictionary;
 * `resources` replaces the page resources; `extraObjects` are appended after the pages.
 */
function textDocument(pages, options = {}) {
  const first = 4;
  const kids = pages.map((_, i) => `${first + i * 2} 0 R`).join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    HELVETICA,
  ];
  pages.forEach((lines, i) => {
    const content = first + i * 2 + 1;
    const resources = options.resources ?? "<< /Font << /F1 3 0 R >> >>";
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources ${resources} /Contents ${content} 0 R ${options.extraPageEntries ?? ""}>>`,
    );
    const data = options.content?.(i) ?? bytes(textContent(lines));
    objects.push({ dict: `<< ${options.contentFilter ?? ""}>>`, stream: data });
  });
  for (const extra of options.extraObjects ?? []) objects.push(extra);
  return objects;
}

const DOCUMENT_ID = "8f1d2c3b4a5e6f708192a3b4c5d6e7f8";

// Standard security handler, revision 2 (RC4, 40 bits).

const PASSWORD_PADDING = Buffer.from(
  "28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A",
  "hex",
);

function padPassword(password) {
  return Buffer.concat([Buffer.from(password, LATIN1), PASSWORD_PADDING]).subarray(0, 32);
}

function md5(...chunks) {
  const hash = createHash("md5");
  for (const chunk of chunks) hash.update(chunk);
  return hash.digest();
}

/** RC4 by hand: OpenSSL 3 may not offer it without the legacy provider. */
function rc4(key, data) {
  try {
    const cipher = createCipheriv("rc4", key, null);
    return Buffer.concat([cipher.update(data), cipher.final()]);
  } catch {
    const s = Array.from({ length: 256 }, (_, i) => i);
    let j = 0;
    for (let i = 0; i < 256; i += 1) {
      j = (j + s[i] + key[i % key.length]) & 0xff;
      [s[i], s[j]] = [s[j], s[i]];
    }
    const out = Buffer.alloc(data.length);
    let i = 0;
    j = 0;
    for (let n = 0; n < data.length; n += 1) {
      i = (i + 1) & 0xff;
      j = (j + s[i]) & 0xff;
      [s[i], s[j]] = [s[j], s[i]];
      out[n] = data[n] ^ s[(s[i] + s[j]) & 0xff];
    }
    return out;
  }
}

function encryption({ user, owner }) {
  const permissions = -4;
  const o = rc4(md5(padPassword(owner)).subarray(0, 5), padPassword(user));
  const p = Buffer.alloc(4);
  p.writeInt32LE(permissions);
  const key = md5(padPassword(user), o, p, Buffer.from(DOCUMENT_ID, "hex")).subarray(0, 5);
  const u = rc4(key, PASSWORD_PADDING);
  const dict = `<< /Filter /Standard /V 1 /R 2 /O <${o.toString("hex")}> /U <${u.toString("hex")}> /P ${permissions} >>`;
  const encrypt = (num, data) => {
    const objectKey = md5(
      key,
      Buffer.from([num & 0xff, (num >> 8) & 0xff, (num >> 16) & 0xff, 0, 0]),
    ).subarray(0, 10);
    return rc4(objectKey, data);
  };
  return { dict, encrypt };
}

function encryptedDocument(passwords) {
  const { dict, encrypt } = encryption(passwords);
  const objects = textDocument([OFFER_LINES_PAGE_1, OFFER_LINES_PAGE_2]);
  objects.push(dict);
  const encryptRef = objects.length;
  // The Encrypt dictionary itself is never encrypted; only stream data is (no string outside one).
  return serialise(objects, {
    trailer: `/Encrypt ${encryptRef} 0 R /ID [<${DOCUMENT_ID}> <${DOCUMENT_ID}>] `,
    encrypt: (num, data) => (num === encryptRef ? data : encrypt(num, data)),
  });
}

const ID_TRAILER = `/ID [<${DOCUMENT_ID}> <${DOCUMENT_ID}>] `;

function fixtures() {
  const offer = serialise(textDocument([OFFER_LINES_PAGE_1, OFFER_LINES_PAGE_2]), {
    trailer: ID_TRAILER,
  });

  const manyPages = Array.from({ length: 21 }, (_, i) => [
    `Page ${i + 1} of a 21-page document.`,
    "Each page holds one short line of text so that the page limit is what refuses it.",
  ]);

  // An image-only page: what a scanned offer looks like (no text layer).
  const imageXObject = {
    dict: "<< /Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode >>",
    stream: deflateSync(Buffer.alloc(64, 0x80)),
  };
  const scanned = serialise(
    textDocument([[]], {
      resources: "<< /XObject << /Im1 6 0 R >> >>",
      content: () => bytes("q 612 0 0 792 0 0 cm /Im1 Do Q\n"),
      extraObjects: [imageXObject],
    }),
    { trailer: ID_TRAILER },
  );

  // A declared 60000 x 60000 RGB image (10.8 GB decoded) next to the offer text: text extraction
  // never decodes images, so the text comes out and the image costs nothing.
  const hugeImage = serialise(
    textDocument([OFFER_LINES_PAGE_1], {
      resources: "<< /Font << /F1 3 0 R >> /XObject << /Im1 6 0 R >> >>",
      content: () =>
        Buffer.concat([
          bytes("q 100 0 0 100 400 600 cm /Im1 Do Q\n"),
          bytes(textContent(OFFER_LINES_PAGE_1)),
        ]),
      extraObjects: [
        {
          dict: "<< /Type /XObject /Subtype /Image /Width 60000 /Height 60000 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode >>",
          stream: deflateSync(Buffer.alloc(4096, 0)),
        },
      ],
    }),
    { trailer: ID_TRAILER },
  );

  // A Flate bomb: a 256 KiB-ish content stream that inflates to 256 MiB of spaces, which the
  // content lexer must decode to read: past the worker's memory ceiling.
  const bombData = deflateSync(Buffer.alloc(256 * 1024 * 1024, 0x20), { level: 9 });
  const flateBomb = serialise(
    textDocument([[]], {
      content: () => bombData,
      contentFilter: "/Filter /FlateDecode ",
    }),
    { trailer: ID_TRAILER },
  );

  // 60 000 nested arrays in the page dictionary: a parser that recursed without a bound would
  // overflow its stack.
  const depth = 60_000;
  const deepNesting = serialise(
    textDocument([OFFER_LINES_PAGE_1], {
      extraPageEntries: `/Nested ${"[".repeat(depth)}${"]".repeat(depth)} `,
    }),
    { trailer: ID_TRAILER },
  );

  // The offer cut in the middle of its first stream: no xref, no trailer.
  const truncated = offer.subarray(0, Math.floor(offer.length / 3));

  return {
    "offer.pdf": offer,
    "pages-21.pdf": serialise(textDocument(manyPages), { trailer: ID_TRAILER }),
    "encrypted-user-password.pdf": encryptedDocument({
      user: "user-secret",
      owner: "owner-secret",
    }),
    "encrypted-owner-only.pdf": encryptedDocument({ user: "", owner: "owner-secret" }),
    "scanned.pdf": scanned,
    "huge-image.pdf": hugeImage,
    "flate-bomb.pdf": flateBomb,
    "deep-nesting.pdf": deepNesting,
    "truncated.pdf": truncated,
  };
}

async function main() {
  const dir = resolve(process.argv[2] ?? DEFAULT_DIR);
  await mkdir(dir, { recursive: true });
  for (const [name, data] of Object.entries(fixtures())) {
    await writeFile(join(dir, name), data);
    console.log(`${name}\t${data.length} bytes`);
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
