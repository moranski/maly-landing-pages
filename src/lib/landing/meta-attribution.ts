// Co-authored-by: Codex <codex@openai.com>
export const META_CLICK_ID = /^[A-Za-z0-9_-]{1,512}$/;

export function metaBrowserId(value: unknown): string | undefined {
	if (typeof value === "string" && /^fb\.\d{1,2}\.\d{13}\.\d{1,16}(?:\.[A-Za-z0-9]{2,8})?$/.test(value)) return value;
}

export function metaClickId(value: unknown): string | undefined {
	if (typeof value === "string" && /^fb\.\d{1,2}\.\d{13}\.[A-Za-z0-9_-]{1,512}(?:\.[A-Za-z0-9]{2,8})?$/.test(value)) return value;
}

export function referrerOrigin(value: unknown): string | undefined {
	if (typeof value !== "string" || value.length > 2048 || !URL.canParse(value)) return;
	const url = new URL(value);
	if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) return url.origin;
}
