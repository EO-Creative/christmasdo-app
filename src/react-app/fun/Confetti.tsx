import { useEffect, useRef } from "react";

interface Piece {
	x: number;
	y: number;
	vx: number;
	vy: number;
	size: number;
	rotation: number;
	spin: number;
	color: string;
	round: boolean;
}

/** Confetti colours come from the design tokens so they suit light and dark themes. */
const tokenNames = ["--color-festive", "--color-gold", "--color-primary", "--color-focus", "--color-snow"];

function tokenColors(): string[] {
	const styles = getComputedStyle(document.documentElement);
	const colors = tokenNames.map((name) => styles.getPropertyValue(name).trim()).filter(Boolean);
	return colors.length > 0 ? colors : ["currentColor"];
}

/**
 * A one-shot confetti burst on a full-window canvas. Each new `burst` value (> 0) fires again.
 * Render it only when motion is allowed (the caller checks `prefers-reduced-motion`).
 */
export function Confetti({ burst }: { burst: number }) {
	const canvasRef = useRef<HTMLCanvasElement>(null);

	useEffect(() => {
		const canvas = canvasRef.current;
		const context = canvas?.getContext("2d");
		if (!burst || !canvas || !context) return;
		const ratio = Math.min(window.devicePixelRatio || 1, 2);
		const width = canvas.clientWidth;
		const height = canvas.clientHeight;
		canvas.width = width * ratio;
		canvas.height = height * ratio;
		context.setTransform(ratio, 0, 0, ratio, 0, 0);

		const colors = tokenColors();
		const count = Math.min(160, Math.round(width / 5));
		const pieces: Piece[] = Array.from({ length: count }, (_, index) => {
			const fromLeft = index % 2 === 0;
			const angle = (fromLeft ? -60 : -120) + (Math.random() - 0.5) * 50;
			const speed = 9 + Math.random() * 9;
			return {
				x: fromLeft ? width * 0.15 : width * 0.85,
				y: height * 0.75,
				vx: Math.cos((angle * Math.PI) / 180) * speed,
				vy: Math.sin((angle * Math.PI) / 180) * speed,
				size: 6 + Math.random() * 6,
				rotation: Math.random() * Math.PI,
				spin: (Math.random() - 0.5) * 0.3,
				color: colors[index % colors.length],
				round: Math.random() < 0.3,
			};
		});

		let frame = 0;
		const started = performance.now();
		const draw = (now: number) => {
			const elapsed = now - started;
			context.clearRect(0, 0, width, height);
			context.globalAlpha = Math.max(0, 1 - Math.max(0, elapsed - 2200) / 1000);
			for (const piece of pieces) {
				piece.vy += 0.32;
				piece.vx *= 0.99;
				piece.vy *= 0.99;
				piece.x += piece.vx;
				piece.y += piece.vy;
				piece.rotation += piece.spin;
				context.save();
				context.translate(piece.x, piece.y);
				context.rotate(piece.rotation);
				context.fillStyle = piece.color;
				if (piece.round) {
					context.beginPath();
					context.arc(0, 0, piece.size / 2.4, 0, Math.PI * 2);
					context.fill();
				} else {
					context.fillRect(-piece.size / 2, -piece.size / 4, piece.size, piece.size / 2);
				}
				context.restore();
			}
			if (elapsed < 3200) frame = requestAnimationFrame(draw);
			else context.clearRect(0, 0, width, height);
		};
		frame = requestAnimationFrame(draw);
		return () => {
			cancelAnimationFrame(frame);
			context.clearRect(0, 0, width, height);
		};
	}, [burst]);

	return <canvas ref={canvasRef} className="fun-confetti" aria-hidden="true" />;
}
