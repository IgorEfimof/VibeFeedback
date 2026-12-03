import assert from "node:assert/strict";
import { sniffImageType } from "../src/index.js";

const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const webp = Uint8Array.from([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50
]);

assert.equal(sniffImageType(jpeg), "image/jpeg");
assert.equal(sniffImageType(png), "image/png");
assert.equal(sniffImageType(webp), "image/webp");

// A client-provided MIME type or filename is not enough: unknown signatures fail closed.
assert.equal(sniffImageType(new Uint8Array()), "");
assert.equal(sniffImageType(Uint8Array.from([0xff, 0xd8])), "");
assert.equal(sniffImageType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47])), "");
assert.equal(sniffImageType(Uint8Array.from([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00,
  0x4e, 0x4f, 0x50, 0x45
])), "");
assert.equal(sniffImageType(new TextEncoder().encode("not an image")), "");

console.log("Attachment validation tests passed: JPEG, PNG, WebP signatures and invalid inputs.");
