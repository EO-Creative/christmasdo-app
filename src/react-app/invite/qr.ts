import qrcode from "qrcode-generator";

/** A QR code as an SVG path of 1×1 module squares (no quiet zone; add one when drawing). */
export interface QrMatrix {
	/** Modules per side. */
	size: number;
	/** SVG path data drawing every dark module, in module units. */
	path: string;
}

/** Encodes `text` (UTF-8, error correction M, automatic version) as a QR path. */
export function createQrMatrix(text: string): QrMatrix {
	const qr = qrcode(0, "M");
	// The library maps each char code to one byte, so pass the UTF-8 bytes as a binary string.
	qr.addData(String.fromCharCode(...new TextEncoder().encode(text)), "Byte");
	qr.make();
	const size = qr.getModuleCount();
	let path = "";
	for (let row = 0; row < size; row++) {
		for (let col = 0; col < size; col++) {
			// Merge horizontal runs of dark modules into one rectangle to keep the path short.
			if (!qr.isDark(row, col)) continue;
			let run = 1;
			while (col + run < size && qr.isDark(row, col + run)) run++;
			path += `M${col} ${row}h${run}v1h-${run}z`;
			col += run - 1;
		}
	}
	return { size, path };
}

/** Quiet zone around the code, in modules (the spec asks for 4). */
export const QR_QUIET_ZONE = 4;
