import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [
		sveltekit({
			// Static files only: the site can go to any static host.
			adapter: adapter(),
			// Set BASE_PATH when the site is served from a sub-folder, e.g. /campus-map on GitHub Pages.
			paths: { base: process.env.BASE_PATH ?? '' }
		})
	]
});
