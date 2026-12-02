/**
 * The downloadable invite image: a standalone 1080×1350 SVG (pure string building, unit-tested in
 * invite-image.test.mjs) rasterised to PNG in the browser. Colours are fixed brand colours rather
 * than theme tokens because the image leaves the app.
 */
import { escapeHtml } from "../../shared/invite.ts";
import { QR_QUIET_ZONE, type QrMatrix } from "./qr.ts";

export const INVITE_IMAGE_WIDTH = 1080;
export const INVITE_IMAGE_HEIGHT = 1350;

export interface InviteImageInput {
	name: string;
	/** "Friday 12 December 2026" or "Date to be decided". */
	dateLine: string;
	/** "From 7pm" or undefined. */
	timeLine?: string;
	/** Area label or undefined. */
	areaLine?: string;
	/** Organiser's note when opted in. */
	note?: string;
	/** Short host shown under the QR code, e.g. "christmasdo.app". */
	host: string;
	qr: QrMatrix;
}

/**
 * Greedy word wrap by character count (a fair proxy for proportional fonts at these sizes).
 * Words longer than a line are hard-split. The last allowed line ends with "…" if text remains.
 */
export function wrapText(text: string, maxChars: number, maxLines: number): string[] {
	const words = text.trim().split(/\s+/).filter(Boolean).flatMap((word) => {
		const pieces: string[] = [];
		for (let index = 0; index < word.length; index += maxChars) pieces.push(word.slice(index, index + maxChars));
		return pieces;
	});
	const lines: string[] = [];
	let current = "";
	let consumed = 0;
	for (const word of words) {
		const candidate = current ? `${current} ${word}` : word;
		if (candidate.length <= maxChars) {
			current = candidate;
			consumed++;
			continue;
		}
		lines.push(current);
		current = word;
		consumed++;
		if (lines.length === maxLines) {
			consumed--;
			current = "";
			break;
		}
	}
	if (current && lines.length < maxLines) lines.push(current);
	if (consumed < words.length && lines.length > 0) {
		const last = lines[lines.length - 1];
		lines[lines.length - 1] = `${last.length >= maxChars ? last.slice(0, maxChars - 1).trimEnd() : last}…`;
	}
	return lines;
}

const serif = "'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, serif";
const sans = "'Helvetica Neue', Arial, system-ui, sans-serif";

/** Builds the invite as a standalone SVG document string. Every text value is escaped. */
export function buildInviteSvg(input: InviteImageInput): string {
	const width = INVITE_IMAGE_WIDTH;
	const centre = width / 2;
	const parts: string[] = [];
	const text = (y: number, value: string, attributes: string) =>
		parts.push(`<text x="${centre}" y="${y}" text-anchor="middle" ${attributes}>${escapeHtml(value)}</text>`);

	let y = 250;
	text(y, "YOU’RE INVITED TO", `font-family="${sans}" font-size="30" font-weight="700" letter-spacing="8" fill="#e7cf8f"`);

	const nameLines = wrapText(input.name, input.name.length > 40 ? 22 : 18, 3);
	const nameSize = nameLines.length > 2 ? 72 : 84;
	y += 40;
	for (const line of nameLines) {
		y += Math.round(nameSize * 1.12);
		text(y, line, `font-family="${serif}" font-size="${nameSize}" font-weight="700" fill="#fffdf8"`);
	}

	y += 60;
	parts.push(`<path d="M${centre - 150} ${y}H${centre - 30}M${centre + 30} ${y}H${centre + 150}" stroke="#c9a24a" stroke-width="2" stroke-linecap="round"/>`);
	parts.push(`<path d="M${centre} ${y - 14}l4 9 10 1.5-7 7 1.7 10L${centre} ${y + 9}l-8.7 4.5 1.7-10-7-7 10-1.5Z" fill="#e7cf8f"/>`);

	y += 80;
	text(y, input.dateLine, `font-family="${sans}" font-size="42" font-weight="700" fill="#fffdf8"`);
	const details = [input.timeLine, input.areaLine].filter((value): value is string => Boolean(value));
	if (details.length > 0) {
		y += 56;
		text(y, wrapText(details.join(" · "), 46, 1)[0], `font-family="${sans}" font-size="34" fill="#e2efe6"`);
	}

	if (input.note) {
		y += 30;
		for (const line of wrapText(input.note, 50, 3)) {
			y += 44;
			text(y, line, `font-family="${serif}" font-size="32" font-style="italic" fill="#e7cf8f"`);
		}
	}

	// QR code on a cream tile, anchored to the bottom.
	const tile = 300;
	const tileX = centre - tile / 2;
	const tileY = INVITE_IMAGE_HEIGHT - 150 - tile;
	const modules = input.qr.size + QR_QUIET_ZONE * 2;
	const scale = tile / modules;
	parts.push(`<rect x="${tileX}" y="${tileY}" width="${tile}" height="${tile}" rx="24" fill="#fffdf8"/>`);
	parts.push(`<path transform="translate(${tileX + QR_QUIET_ZONE * scale} ${tileY + QR_QUIET_ZONE * scale}) scale(${scale})" d="${input.qr.path}" fill="#08170f" shape-rendering="crispEdges"/>`);
	text(tileY + tile + 56, `Scan to join · ${input.host}`, `font-family="${sans}" font-size="30" fill="#8cc5a6"`);

	const lights = [
		["#e27b8c", 90], ["#e7cf8f", 270], ["#8cc5a6", 450], ["#e27b8c", 630], ["#e7cf8f", 810], ["#8cc5a6", 990],
	] as const;

	return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${INVITE_IMAGE_HEIGHT}" viewBox="0 0 ${width} ${INVITE_IMAGE_HEIGHT}">
<defs><radialGradient id="bg" cx="0.5" cy="0" r="1.1"><stop offset="0" stop-color="#236047"/><stop offset="0.55" stop-color="#143a2a"/><stop offset="1" stop-color="#08170f"/></radialGradient></defs>
<rect width="${width}" height="${INVITE_IMAGE_HEIGHT}" fill="url(#bg)"/>
<rect x="36" y="36" width="${width - 72}" height="${INVITE_IMAGE_HEIGHT - 72}" rx="36" fill="none" stroke="#c9a24a" stroke-opacity="0.55" stroke-width="3"/>
<path d="M36 110 Q 135 150 225 128 T 405 128 T 585 128 T 765 128 T 945 128 T 1044 110" stroke="#e7cf8f" stroke-opacity="0.45" stroke-width="2" fill="none"/>
${lights.map(([colour, x]) => `<circle cx="${x}" cy="138" r="9" fill="${colour}"/>`).join("")}
${parts.join("\n")}
</svg>`;
}

/** Rasterises an SVG string to a PNG blob via an <img> and a canvas. Browser only. */
export async function svgToPngBlob(svg: string, width: number, height: number): Promise<Blob> {
	const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
	try {
		const image = new Image();
		image.decoding = "async";
		await new Promise<void>((resolve, reject) => {
			image.onload = () => resolve();
			image.onerror = () => reject(new Error("The invite image could not be drawn."));
			image.src = url;
		});
		const canvas = document.createElement("canvas");
		canvas.width = width;
		canvas.height = height;
		const context = canvas.getContext("2d");
		if (!context) throw new Error("Canvas is not available.");
		context.drawImage(image, 0, 0, width, height);
		return await new Promise<Blob>((resolve, reject) => {
			canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The invite image could not be saved."))), "image/png");
		});
	} finally {
		URL.revokeObjectURL(url);
	}
}

/** Triggers a download of `blob` as `filename`. Browser only. */
export function downloadBlob(blob: Blob, filename: string): void {
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	document.body.append(link);
	link.click();
	link.remove();
	window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** "acme-christmas-do-invite.png" */
export function inviteFilename(name: string): string {
	const slug = name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
	return `${slug || "christmas-do"}-invite.png`;
}
