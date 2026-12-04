import { describe, expect, it } from "vitest";
import { processImage } from "../src/utils/image-process.ts";
import { detectSupportedImageMimeType } from "../src/utils/mime.ts";

function createTinyBmp1x1Red24bpp(): Buffer {
	const buffer = Buffer.alloc(58);
	buffer.write("BM", 0, "ascii");
	buffer.writeUInt32LE(buffer.length, 2);
	buffer.writeUInt32LE(54, 10);
	buffer.writeUInt32LE(40, 14);
	buffer.writeInt32LE(1, 18);
	buffer.writeInt32LE(1, 22);
	buffer.writeUInt16LE(1, 26);
	buffer.writeUInt16LE(24, 28);
	buffer.writeUInt32LE(0, 30);
	buffer.writeUInt32LE(4, 34);
	buffer[56] = 0xff;
	return buffer;
}

/** PNG signature, an IHDR chunk, and an acTL chunk. The detector rejects animated PNG. */
function createAnimatedPngHeader(): Buffer {
	const buffer = Buffer.alloc(8 + 8 + 13 + 4 + 8);
	buffer.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
	buffer.writeUInt32BE(13, 8);
	buffer.write("IHDR", 12, "ascii");
	buffer.write("acTL", 8 + 8 + 13 + 4 + 4, "ascii");
	return buffer;
}

function expectPngMagic(base64Data: string): void {
	const buffer = Buffer.from(base64Data, "base64");
	expect(buffer[0]).toBe(0x89);
	expect(buffer[1]).toBe(0x50);
	expect(buffer[2]).toBe(0x4e);
	expect(buffer[3]).toBe(0x47);
}

describe("image processing pipeline", () => {
	it.each(["GIF87a", "GIF89a"])("detects the complete %s signature", (signature) => {
		expect(detectSupportedImageMimeType(Buffer.from(signature, "ascii"))).toBe("image/gif");
	});

	it("detects BMP files from magic bytes", () => {
		expect(detectSupportedImageMimeType(createTinyBmp1x1Red24bpp())).toBe("image/bmp");
	});

	it("converts BMP files to PNG attachments when auto-resize is disabled", async () => {
		const result = await processImage(createTinyBmp1x1Red24bpp(), "image/bmp", { autoResizeImages: false });

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.mimeType).toBe("image/png");
		expect(result.hints).toContain("[Image converted from image/bmp to image/png.]");
		expectPngMagic(result.data);
	});

	// #12239: a mismatched label is replayed on every turn, so the session stays broken.
	it("labels PNG, JPEG, GIF, and WebP bytes from their signatures", async () => {
		const png = Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
			"base64",
		);
		const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
		const gif = Buffer.from("GIF89a", "ascii");
		const webp = Buffer.alloc(12);
		webp.write("RIFF", 0, "ascii");
		webp.write("WEBP", 8, "ascii");

		const cases: Array<[Uint8Array, string, string]> = [
			[png, "image/jpeg", "image/png"],
			[jpeg, "image/png", "image/jpeg"],
			[gif, "image/jpeg", "image/gif"],
			[webp, "image/png", "image/webp"],
		];
		for (const [bytes, declared, expected] of cases) {
			const result = await processImage(bytes, declared, { autoResizeImages: false });
			expect(result.ok).toBe(true);
			if (!result.ok) return;
			expect(result.mimeType).toBe(expected);
		}

		const matching = await processImage(png, "image/png", { autoResizeImages: false });
		expect(matching.ok).toBe(true);
		if (!matching.ok) return;
		expect(matching.mimeType).toBe("image/png");

		const resized = await processImage(png, "image/jpeg");
		expect(resized.ok).toBe(true);
		if (!resized.ok) return;
		expect(resized.mimeType).toBe("image/png");
	});

	// Animated PNG is not sniffed. A declared inline type is kept instead of being relabeled or converted.
	it("keeps a declared PNG type for an animated PNG the detector rejects", async () => {
		const bytes = createAnimatedPngHeader();
		expect(detectSupportedImageMimeType(bytes)).toBeNull();

		const result = await processImage(bytes, "image/png", { autoResizeImages: false });

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.mimeType).toBe("image/png");
		expect(result.hints).toEqual([]);
	});

	it("converts BMP bytes labeled as JPEG instead of keeping the label", async () => {
		const result = await processImage(createTinyBmp1x1Red24bpp(), "image/jpeg", { autoResizeImages: false });

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.mimeType).toBe("image/png");
		expect(result.hints).toContain("[Image converted from image/bmp to image/png.]");
		expectPngMagic(result.data);
	});

	it("converts BMP files before auto-resizing", async () => {
		const result = await processImage(createTinyBmp1x1Red24bpp(), "image/bmp");

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.mimeType).toBe("image/png");
		expect(result.hints).toContain("[Image converted from image/bmp to image/png.]");
		expectPngMagic(result.data);
	});
});
