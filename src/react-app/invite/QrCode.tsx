import { useMemo } from "react";
import { createQrMatrix, QR_QUIET_ZONE } from "./qr";

export interface QrCodeProps {
	value: string;
	/** Accessible name, e.g. "QR code for the invite link". */
	label: string;
	className?: string;
}

/**
 * A QR code as inline SVG. Always dark modules on a light tile (with the standard quiet zone), in
 * both themes, so every phone camera can read it.
 */
export function QrCode({ value, label, className }: QrCodeProps) {
	const matrix = useMemo(() => createQrMatrix(value), [value]);
	const extent = matrix.size + QR_QUIET_ZONE * 2;
	return (
		<svg className={`invite-qr${className ? ` ${className}` : ""}`} viewBox={`0 0 ${extent} ${extent}`} role="img" aria-label={label}
			shapeRendering="crispEdges">
			<rect className="invite-qr-tile" width={extent} height={extent} rx={2} />
			<path className="invite-qr-modules" transform={`translate(${QR_QUIET_ZONE} ${QR_QUIET_ZONE})`} d={matrix.path} />
		</svg>
	);
}
