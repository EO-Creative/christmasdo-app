import { Link } from "./Link";

export interface SiteHeaderProps {
	snowOn: boolean;
	onToggleSnow: () => void;
}

export function SiteHeader({ snowOn, onToggleSnow }: SiteHeaderProps) {
	return (
		<header className="site-header">
			<a className="skip-link" href="#main">Skip to content</a>
			<Link to="/" className="brand" aria-label="Christmas Do home">
				<img src="/favicon.svg" alt="" width={32} height={32} />
				<span>Christmas <em>Do</em></span>
			</Link>
			<button type="button" className="btn btn-ghost btn-sm snow-toggle" aria-pressed={snowOn} onClick={onToggleSnow}>
				<span aria-hidden="true">❄︎</span> Snow {snowOn ? "on" : "off"}
			</button>
		</header>
	);
}
