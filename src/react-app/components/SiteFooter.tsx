import { Link } from "./Link";

export function SiteFooter() {
	return (
		<footer className="site-footer">
			<p>Christmas Do · plan your office Christmas party together at <a href="https://christmasdo.app">christmasdo.app</a></p>
			<p>Run a venue? <Link to="/business">Christmas Do for venues</Link></p>
			<p>Place search by <a href="https://www.geoapify.com/" target="_blank" rel="noreferrer">Geoapify</a>; map data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>.</p>
		</footer>
	);
}
