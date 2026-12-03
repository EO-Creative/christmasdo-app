/** Server-side money formatting for human-readable error messages ("£5.00"). All amounts are integer pence. */
export function formatPence(pence: number, currency: string, locale = "en-GB"): string {
	try {
		return new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 })
			.format(pence / 100);
	} catch {
		return `${(pence / 100).toFixed(2)} ${currency}`;
	}
}
