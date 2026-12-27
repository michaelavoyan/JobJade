import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { unzipBounded } from "../src/engine/profile/archive.ts";
import { readCv } from "../src/engine/profile/extract.ts";
import {
  CV_ACCEPT,
  CV_EXTENSIONS,
  CV_FORMAT_HINT,
  CV_SIZE_MB,
  MAX_ARCHIVE_ENTRIES,
  MAX_CV_BYTES,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_UNCOMPRESSED_BYTES,
  MAX_PROFILE_DOC_ARCHIVE_BYTES,
  safeCvFilename,
} from "../src/shared/upload.ts";

test("upload limits stay consistent and documented", () => {
  assert.equal(CV_SIZE_MB, 12);
  assert.equal(CV_ACCEPT, CV_EXTENSIONS.join(","));
  assert.match(CV_FORMAT_HINT, /\.markdown/);
  assert.ok(MAX_CV_BYTES < MAX_IMPORT_BYTES);
  assert.ok(MAX_PROFILE_DOC_ARCHIVE_BYTES < MAX_IMPORT_UNCOMPRESSED_BYTES);
});

test("unzipBounded filters allowlisted entries and enforces archive limits", () => {
  const archive = zipSync({
    "word/document.xml": strToU8("<w:document>hello</w:document>"),
    "word/media/image1.png": new Uint8Array(10),
  });
  const allowed = new Set(["word/document.xml"]);
  const entries = unzipBounded(archive, allowed, {
    maxEntries: 2,
    maxUncompressedBytes: 1024,
  });
  assert.deepEqual(Object.keys(entries), ["word/document.xml"]);

  assert.throws(
    () => unzipBounded(archive, allowed, { maxEntries: 1, maxUncompressedBytes: 1024 }),
    /too many archive entries/,
  );
  assert.throws(
    () => unzipBounded(archive, allowed, { maxEntries: 2, maxUncompressedBytes: 10 }),
    /archive expands too large/,
  );
  assert.ok(MAX_ARCHIVE_ENTRIES > 2);
});

test("readCv rejects oversized files and excessive DOCX archives", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-upload-"));
  try {
    const huge = join(dir, "huge.pdf");
    writeFileSync(huge, Buffer.alloc(MAX_CV_BYTES + 1));
    await assert.rejects(() => readCv(huge), /CV file is too large/);

    const many = join(dir, "many.docx");
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i < 201; i++) files[`word/part${i}.xml`] = strToU8("x");
    files["word/document.xml"] = strToU8(`<w:document>${"a".repeat(300)}</w:document>`);
    writeFileSync(many, zipSync(files));
    await assert.rejects(() => readCv(many), /too many archive entries/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("safeCvFilename uses the canonical extension list", () => {
  assert.equal(safeCvFilename("CV.PDF")?.ext, ".pdf");
  assert.equal(safeCvFilename("cv.markdown")?.ext, ".markdown");
  assert.equal(safeCvFilename("cv.rm"), null);
  assert.equal(safeCvFilename("bad\nname.docx")?.name, "bad name.docx");
});
