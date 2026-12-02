/** A place returned by /api/suggest and /api/geocode. */
export interface GeocodingResult {
	id: string;
	label: string;
	lat: number;
	lon: number;
}

export interface LocationSearchResponse {
	results?: GeocodingResult[];
}
