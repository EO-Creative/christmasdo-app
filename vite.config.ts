import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
	plugins: [react(), cloudflare()],
	// Wrangler writes simulated emails (and other local state) under .wrangler/; don't reload the page
	// when a sign-in email is "sent" in development.
	server: { watch: { ignored: ["**/.wrangler/**"] } },
});
