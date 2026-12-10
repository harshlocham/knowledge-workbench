import { TanStackDevtools } from "@tanstack/react-devtools";
import { useEffect, useState } from "react";

const DEMO_STORAGE_KEY = "kw-demo-mode";

/**
 * Demo mode hides dev-only chrome for clean recordings:
 *  - `?demo=1` turns it on for this browser tab (persists across navigation),
 *    `?demo=0` turns it off again;
 *  - `VITE_HIDE_DEVTOOLS=true` hides devtools for the whole dev server.
 */
function isDemoMode() {
	if (import.meta.env.VITE_HIDE_DEVTOOLS === "true") return true;
	try {
		const flag = new URLSearchParams(window.location.search).get("demo");
		if (flag === "1" || flag === "true") {
			window.sessionStorage.setItem(DEMO_STORAGE_KEY, "1");
		} else if (flag === "0" || flag === "false") {
			window.sessionStorage.removeItem(DEMO_STORAGE_KEY);
		}
		return window.sessionStorage.getItem(DEMO_STORAGE_KEY) === "1";
	} catch {
		return false;
	}
}

/**
 * TanStack devtools, development only. The devtools Vite plugin also strips
 * this from production builds; the `DEV` check keeps it out of `vite preview`
 * style runs too. Rendered after mount so SSR and hydration agree.
 */
export function AppDevtools() {
	const [visible, setVisible] = useState(false);

	useEffect(() => {
		if (!import.meta.env.DEV) return;
		setVisible(!isDemoMode());
	}, []);

	if (!import.meta.env.DEV || !visible) {
		return null;
	}

	// The devtools Vite plugin rewrites this element to `null` in builds.
	return <TanStackDevtools config={{ position: "bottom-right" }} />;
}
