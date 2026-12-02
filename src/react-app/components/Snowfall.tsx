import { useEffect, useRef } from "react";

interface Flake {
	x: number;
	y: number;
	radius: number;
	speed: number;
	drift: number;
	phase: number;
	opacity: number;
}

/**
 * Subtle canvas snowfall behind the page content. Render it only when enabled (the parent decides,
 * honouring `prefers-reduced-motion`). Pauses while the tab is hidden.
 */
export function Snowfall() {
	const canvasRef = useRef<HTMLCanvasElement>(null);

	useEffect(() => {
		const canvas = canvasRef.current;
		const context = canvas?.getContext("2d");
		if (!canvas || !context) return;
		let width = 0;
		let height = 0;
		let flakes: Flake[] = [];
		let frame = 0;
		let last = performance.now();

		const makeFlake = (anywhere: boolean): Flake => ({
			x: Math.random() * width,
			y: anywhere ? Math.random() * height : -6,
			radius: 0.8 + Math.random() * 2.2,
			speed: 12 + Math.random() * 28,
			drift: 6 + Math.random() * 14,
			phase: Math.random() * Math.PI * 2,
			opacity: 0.35 + Math.random() * 0.5,
		});

		const resize = () => {
			const ratio = Math.min(window.devicePixelRatio || 1, 2);
			width = window.innerWidth;
			height = window.innerHeight;
			canvas.width = Math.round(width * ratio);
			canvas.height = Math.round(height * ratio);
			context.setTransform(ratio, 0, 0, ratio, 0, 0);
			const count = Math.round(Math.min(90, Math.max(28, (width * height) / 22_000)));
			flakes = Array.from({ length: count }, () => makeFlake(true));
		};

		const draw = (time: number) => {
			const delta = Math.min(0.05, (time - last) / 1000);
			last = time;
			context.clearRect(0, 0, width, height);
			const color = getComputedStyle(canvas).color || "#ffffff";
			context.fillStyle = color;
			for (const flake of flakes) {
				flake.y += flake.speed * delta;
				flake.phase += delta * 0.8;
				const x = flake.x + Math.sin(flake.phase) * flake.drift;
				if (flake.y > height + 6) Object.assign(flake, makeFlake(false));
				context.globalAlpha = flake.opacity;
				context.beginPath();
				context.arc(x, flake.y, flake.radius, 0, Math.PI * 2);
				context.fill();
			}
			context.globalAlpha = 1;
			frame = window.requestAnimationFrame(draw);
		};

		const handleVisibility = () => {
			window.cancelAnimationFrame(frame);
			if (document.visibilityState === "visible") {
				last = performance.now();
				frame = window.requestAnimationFrame(draw);
			}
		};

		resize();
		frame = window.requestAnimationFrame(draw);
		window.addEventListener("resize", resize);
		document.addEventListener("visibilitychange", handleVisibility);
		return () => {
			window.cancelAnimationFrame(frame);
			window.removeEventListener("resize", resize);
			document.removeEventListener("visibilitychange", handleVisibility);
		};
	}, []);

	return <canvas ref={canvasRef} className="snowfall" aria-hidden="true" />;
}
