// Co-authored-by: Codex <codex@openai.com>
import { META_CLICK_ID, metaBrowserId, metaClickId, referrerOrigin } from "../lib/landing/meta-attribution.ts";

type MetaEvent = "PageView" | "CheckoutClick";
type ConsentWindow = Window & { emprivacy?: { has(category: "marketing"): boolean } };
type Attribution = { fbp: string; fbc?: string; referrer_url?: string };
const sentEvents = new Set<MetaEvent>();
let attribution: Attribution | undefined;

function storeCookie(name: "_fbp" | "_fbc", value: string): void {
	try {
		document.cookie = `${name}=${value}; Path=/; Max-Age=7776000; Secure; SameSite=Lax`;
	} catch {
		// The in-memory attribution still covers both events on this page.
	}
}

function collectAttribution(): Attribution {
	let cookies: string[] = [];
	try {
		cookies = document.cookie.split(/;\s*/);
	} catch {
		// Browsers can block cookie access entirely.
	}
	const readCookie = (name: string) => cookies.find(cookie => cookie.startsWith(`${name}=`))?.slice(name.length + 1);
	// The pilot runs on land.maly.school. Cookies are scoped to the current host.
	const prefix = `fb.${window.location.hostname.split(".").length - 1}.${Date.now()}`;
	let fbp = metaBrowserId(readCookie("_fbp"));
	if (!fbp) {
		fbp = `${prefix}.${crypto.getRandomValues(new Uint32Array(1))[0]}`;
		storeCookie("_fbp", fbp);
	}
	let fbc = metaClickId(readCookie("_fbc"));
	const fbclid = new URLSearchParams(window.location.search).get("fbclid");
	if (fbclid && META_CLICK_ID.test(fbclid) && fbclid !== fbc?.split(".")[3]) {
		fbc = `${prefix}.${fbclid}`;
		storeCookie("_fbc", fbc);
	}
	return { fbp, fbc, referrer_url: referrerOrigin(document.referrer) };
}

export function reportReadingMetaEvent(event: MetaEvent): void {
	if (document.body.dataset.metaPilot !== "reading" || sentEvents.has(event)) return;
	if (!(window as ConsentWindow).emprivacy?.has("marketing")) return;
	if ((window.navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true) return;

	attribution ??= collectAttribution();
	sentEvents.add(event);
	void fetch("/api/reading-meta-event", {
		method: "POST",
		headers: { "X-Landing-Event": event, "Content-Type": "application/json" },
		body: JSON.stringify(attribution),
		keepalive: true,
		referrerPolicy: "same-origin",
	}).catch(() => {});
}

export function installReadingMetaEvents(): void {
	const report = () => reportReadingMetaEvent("PageView");
	// EmPrivacy reloads after saving consent. Report from the reloaded page so
	// granting Marketing does not count the same visit twice.
	if (document.readyState !== "complete") document.addEventListener("DOMContentLoaded", report, { once: true });
	report();

	const checkout = document.querySelector<HTMLAnchorElement>("a[data-meta-checkout]");
	if (checkout?.protocol === "https:" && checkout.origin !== window.location.origin) {
		checkout.addEventListener("click", () => reportReadingMetaEvent("CheckoutClick"));
	}
}
