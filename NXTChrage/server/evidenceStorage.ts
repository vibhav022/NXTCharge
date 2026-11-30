import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { AppError } from "./domain.ts";

export interface StoredEvidenceResult {
  safeFilename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  metadataStripped: boolean;
  storageBackend: "local_private" | "memory_isolated";
}

export interface EvidenceStorageProvider {
  readonly backendName: "local_private" | "memory_isolated";
  save(buffer: Buffer, ext: string): StoredEvidenceResult;
  read(safeFilename: string): Buffer;
}

const MAX_EVIDENCE_BYTES = 2 * 1024 * 1024; // 2 MB
export const DEFAULT_RETENTION_DAYS = Math.max(
  30,
  Number(process.env.EVIDENCE_RETENTION_DAYS || 180),
);

/**
 * Validates actual file magic bytes rather than trusting MIME headers or filenames.
 */
export function detectValidatedFileType(buf: Buffer): {
  mimeType: string;
  ext: string;
} {
  if (buf.length < 12) {
    throw new AppError(400, "Evidence file is empty or corrupted.");
  }
  if (buf.length > MAX_EVIDENCE_BYTES) {
    throw new AppError(
      400,
      "Evidence file exceeds the 2 MB maximum size limit.",
    );
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: "image/jpeg", ext: "jpg" };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { mimeType: "image/png", ext: "png" };
  }
  // WebP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { mimeType: "image/webp", ext: "webp" };
  }
  // PDF: %PDF-
  if (buf.subarray(0, 5).toString("ascii") === "%PDF-") {
    return { mimeType: "application/pdf", ext: "pdf" };
  }
  throw new AppError(
    400,
    "Unsupported or invalid file content. Only valid JPEG, PNG, WebP images or PDF documents are permitted.",
  );
}

/**
 * Strips EXIF/APP1 location & camera metadata from JPEG buffers and eXIf/tEXt
 * chunks from PNG buffers without altering image pixels.
 */
export function stripMetadataFromBuffer(
  buf: Buffer,
  mimeType: string,
): { cleanBuffer: Buffer; stripped: boolean } {
  if (mimeType === "image/jpeg") {
    const out: Buffer[] = [buf.subarray(0, 2)]; // SOI FF D8
    let offset = 2;
    let stripped = false;
    while (offset + 4 <= buf.length) {
      if (buf[offset] !== 0xff) {
        out.push(buf.subarray(offset));
        break;
      }
      const marker = buf[offset + 1];
      // SOS (Start of Scan FF DA) or EOI (FF D9) -> rest is scan data
      if (marker === 0xda || marker === 0xd9) {
        out.push(buf.subarray(offset));
        break;
      }
      const len = buf.readUInt16BE(offset + 2);
      if (len < 2 || offset + 2 + len > buf.length) {
        out.push(buf.subarray(offset));
        break;
      }
      // Drop APP1 (EXIF/XMP: 0xE1) and APP13 (IPTC: 0xED) and COM (0xFE)
      if (marker === 0xe1 || marker === 0xed || marker === 0xfe) {
        stripped = true;
      } else {
        out.push(buf.subarray(offset, offset + 2 + len));
      }
      offset += 2 + len;
    }
    return { cleanBuffer: Buffer.concat(out), stripped };
  }

  if (mimeType === "image/png") {
    const out: Buffer[] = [buf.subarray(0, 8)];
    let offset = 8;
    let stripped = false;
    while (offset + 12 <= buf.length) {
      const length = buf.readUInt32BE(offset);
      const chunkType = buf.subarray(offset + 4, offset + 8).toString("ascii");
      const total = 12 + length;
      if (offset + total > buf.length) {
        out.push(buf.subarray(offset));
        break;
      }
      if (["eXIf", "tEXt", "zTXt", "iTXt"].includes(chunkType)) {
        stripped = true;
      } else {
        out.push(buf.subarray(offset, offset + total));
      }
      offset += total;
    }
    return { cleanBuffer: Buffer.concat(out), stripped };
  }

  return { cleanBuffer: buf, stripped: false };
}

class MemoryEvidenceStorage implements EvidenceStorageProvider {
  readonly backendName = "memory_isolated" as const;
  private files = new Map<string, Buffer>();

  save(buffer: Buffer, ext: string): StoredEvidenceResult {
    const safeFilename = `${randomUUID()}.${ext}`;
    this.files.set(safeFilename, buffer);
    return {
      safeFilename,
      mimeType: "",
      sizeBytes: buffer.length,
      sha256: createHash("sha256").update(buffer).digest("hex"),
      metadataStripped: true,
      storageBackend: this.backendName,
    };
  }

  read(safeFilename: string): Buffer {
    const b = this.files.get(safeFilename);
    if (!b) throw new AppError(404, "Evidence file not found.");
    return b;
  }
}

class LocalProtectedEvidenceStorage implements EvidenceStorageProvider {
  readonly backendName = "local_private" as const;
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  save(buffer: Buffer, ext: string): StoredEvidenceResult {
    const safeFilename = `${randomUUID()}.${ext}`;
    const fullPath = join(this.dir, safeFilename);
    writeFileSync(fullPath, buffer, { mode: 0o600 });
    return {
      safeFilename,
      mimeType: "",
      sizeBytes: buffer.length,
      sha256: createHash("sha256").update(buffer).digest("hex"),
      metadataStripped: true,
      storageBackend: this.backendName,
    };
  }

  read(safeFilename: string): Buffer {
    const sanitized = safeFilename.replace(/[^a-zA-Z0-9._-]/g, "");
    const fullPath = join(this.dir, sanitized);
    if (!existsSync(fullPath)) {
      throw new AppError(404, "Evidence file not found.");
    }
    return readFileSync(fullPath);
  }
}

let cachedProvider: EvidenceStorageProvider | null = null;

export function getEvidenceStorage(): EvidenceStorageProvider {
  if (cachedProvider) return cachedProvider;
  const dbPath = process.env.DATABASE_PATH || "./data/voltghar-live.db";
  if (dbPath === ":memory:") {
    cachedProvider = new MemoryEvidenceStorage();
    return cachedProvider;
  }
  const dir = process.env.EVIDENCE_DIR || "./data/private-evidence";
  cachedProvider = new LocalProtectedEvidenceStorage(dir);
  return cachedProvider;
}
