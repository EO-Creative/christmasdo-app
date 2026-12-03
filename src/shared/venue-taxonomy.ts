/**
 * Curated, human-labelled venue taxonomy shared by the Worker and the client.
 *
 * Category ids are real Geoapify Places categories (https://apidocs.geoapify.com/docs/places/#categories),
 * limited to ones that make sense for an office party. `terms` are the phrase rules used without AI;
 * the AI model may only choose ids from this table. Never rename an existing label: shared-search
 * snapshots store labels in `details` and are validated against this table.
 */
export type VenueType = "activities" | "food" | "drinks";

export interface TaxonomyCategory {
	id: string;
	type: VenueType;
	/** Plural, lower-case unless a proper adjective ("Indian restaurants"). */
	label: string;
	/** Phrase rule for the no-AI parser. Omitted for categories only the model (or a reference venue) selects. */
	terms?: RegExp;
}

const cuisine = (slug: string, adjective: string, terms?: RegExp): TaxonomyCategory => ({
	id: `catering.restaurant.${slug}`, type: "food", label: `${adjective} restaurants`, terms,
});

/**
 * Activities. The first twelve entries are the original categories, in their original order
 * (rule output order and saved labels depend on it).
 */
export const activityTaxonomy: readonly TaxonomyCategory[] = Object.freeze([
	{ id: "sport.sports_centre", type: "activities", label: "sports centres", terms: /\b(?:sports?\s+cent(?:er|re)s?|sports?\s+clubs?|leisure\s+cent(?:er|re)s?)\b/i },
	{ id: "sport.sports_hall", type: "activities", label: "sports halls", terms: /\bsports?\s+halls?\b/i },
	{ id: "sport.ice_rink", type: "activities", label: "ice rinks", terms: /\b(?:ice\s+rinks?|ice[\s-]skating)\b/i },
	{ id: "entertainment.bowling_alley", type: "activities", label: "bowling alleys", terms: /\b(?:bowling|ten[\s-]?pin)\b/i },
	{ id: "entertainment.escape_game", type: "activities", label: "escape rooms", terms: /\b(?:escape\s+rooms?|escape\s+games?)\b/i },
	{ id: "entertainment.miniature_golf", type: "activities", label: "mini-golf", terms: /\b(?:mini(?:ature)?[\s-]?golf|crazy[\s-]?golf|putt(?:ing)?\s+golf)\b/i },
	{ id: "entertainment.amusement_arcade", type: "activities", label: "arcades", terms: /\b(?:arcades?|amusement\s+arcades?)\b/i },
	{ id: "entertainment.cinema", type: "activities", label: "cinemas", terms: /\b(?:cinemas?|movie\s+theat(?:er|re)s?|(?:see|watch)\s+a\s+(?:film|movie))\b/i },
	{ id: "entertainment.culture.theatre", type: "activities", label: "theatres", terms: /\b(?:theat(?:er|re)s?|live\s+shows?|pantos?|pantomimes?|musicals?)\b/i },
	{ id: "sport.fitness.gym", type: "activities", label: "gyms", terms: /\bgyms?\b/i },
	{ id: "sport.swimming_pool", type: "activities", label: "swimming pools", terms: /\b(?:swimming|swimming\s+pools?)\b/i },
	{ id: "sport.golf_course", type: "activities", label: "golf courses", terms: /\bgolf\b/i },
	{ id: "entertainment.activity_park", type: "activities", label: "activity parks", terms: /\b(?:activity\s+parks?|adventure\s+parks?|activity\s+cent(?:er|re)s?)\b/i },
	{ id: "entertainment.activity_park.climbing", type: "activities", label: "climbing centres", terms: /\b(?:climbing|bouldering)\b/i },
	{ id: "entertainment.activity_park.trampoline", type: "activities", label: "trampoline parks", terms: /\btrampolin(?:e|es|ing)\b/i },
	{ id: "entertainment.flying_fox", type: "activities", label: "zip lines", terms: /\b(?:zip[\s-]?lin(?:e|es|ing)|zip[\s-]?wires?)\b/i },
	{ id: "entertainment.theme_park", type: "activities", label: "theme parks", terms: /\btheme\s+parks?\b/i },
	{ id: "entertainment.water_park", type: "activities", label: "water parks", terms: /\bwater\s*parks?\b/i },
	{ id: "entertainment.museum", type: "activities", label: "museums", terms: /\bmuseums?\b/i },
	{ id: "entertainment.culture.gallery", type: "activities", label: "art galleries", terms: /\b(?:art\s+)?galler(?:y|ies)\b/i },
	{ id: "entertainment.culture.arts_centre", type: "activities", label: "arts centres", terms: /\barts?\s+cent(?:er|re)s?\b/i },
	{ id: "entertainment.aquarium", type: "activities", label: "aquariums", terms: /\baquari(?:um|ums|a)\b/i },
	{ id: "entertainment.planetarium", type: "activities", label: "planetariums", terms: /\bplanetari(?:um|ums|a)\b/i },
	{ id: "entertainment.zoo", type: "activities", label: "zoos", terms: /\bzoos?\b/i },
	{ id: "adult.casino", type: "activities", label: "casinos", terms: /\bcasinos?\b/i },
	{ id: "leisure.spa", type: "activities", label: "spas", terms: /\b(?:spas?|spa\s+days?)\b/i },
	{ id: "leisure.spa.sauna", type: "activities", label: "saunas", terms: /\bsaunas?\b/i },
	{ id: "sport.fitness.fitness_centre", type: "activities", label: "fitness centres", terms: /\bfitness\s+(?:cent(?:er|re)s?|class(?:es)?)\b/i },
	{ id: "sport.track", type: "activities", label: "karting and race tracks", terms: /\b(?:go[\s-]?kart(?:s|ing)?|karting|race\s*tracks?)\b/i },
	{ id: "sport.shooting", type: "activities", label: "shooting ranges", terms: /\b(?:shooting(?:\s+(?:ranges?|grounds?))?|clay\s+pigeons?)\b/i },
	{ id: "sport.pitch", type: "activities", label: "sports pitches", terms: /\b(?:(?:five|5|six|6|seven|7)[\s-]a[\s-]side|football\s+pitch(?:es)?)\b/i },
	{ id: "sport.horse_riding", type: "activities", label: "horse riding", terms: /\bhorse[\s-]?riding\b/i },
	{ id: "sport.dive_centre", type: "activities", label: "dive centres", terms: /\b(?:scuba|dive\s+cent(?:er|re)s?)\b/i },
]);

/** Restaurants by cuisine: every catering.restaurant.* cuisine Geoapify supports. First twelve: the originals. */
export const cuisineTaxonomy: readonly TaxonomyCategory[] = Object.freeze([
	cuisine("lebanese", "Lebanese", /\b(?:lebanese|mezze|meze)\b/i),
	cuisine("italian", "Italian", /\b(?:italian|pasta|trattoria)\b/i),
	cuisine("indian", "Indian", /\b(?:indian|curry|curries|balti|tandoori|biryani)\b/i),
	cuisine("chinese", "Chinese", /\b(?:chinese|cantonese|sichuan|szechuan|dim\s+sum)\b/i),
	cuisine("mexican", "Mexican", /\b(?:mexican|burritos?|fajitas?)\b/i),
	cuisine("thai", "Thai", /\bthai\b/i),
	cuisine("japanese", "Japanese", /\b(?:japanese|izakaya|sushi|ramen)\b/i),
	cuisine("french", "French", /\b(?:french|bistros?|brasseries?)\b/i),
	cuisine("greek", "Greek", /\b(?:greek|souvlaki|gyros)\b/i),
	cuisine("turkish", "Turkish", /\bturkish\b/i),
	cuisine("korean", "Korean", /\bkorean\b/i),
	cuisine("spanish", "Spanish", /\b(?:spanish|paella)\b/i),
	cuisine("afghan", "Afghan", /\bafghan\b/i),
	cuisine("african", "African", /\b(?:african|nigerian|ghanaian)\b/i),
	cuisine("american", "American", /\b(?:american|diner)\b/i),
	cuisine("arab", "Arabic", /\b(?:arab(?:ic|ian)?|middle[\s-]eastern)\b/i),
	cuisine("argentinian", "Argentinian", /\bargentin(?:ian|e)\b/i),
	cuisine("asian", "Asian", /\b(?:asian|pan[\s-]asian)\b/i),
	cuisine("austrian", "Austrian", /\baustrian\b/i),
	cuisine("balkan", "Balkan", /\bbalkan\b/i),
	cuisine("barbecue", "barbecue", /\b(?:bbq|barbecue|barbeque|smokehouse)\b/i),
	cuisine("bavarian", "Bavarian", /\bbavarian\b(?!\s+(?:beer|bar|pub))/i),
	cuisine("beef_bowl", "beef bowl"),
	cuisine("belgian", "Belgian", /\bbelgian\b(?!\s+(?:beers?|bar|pub))/i),
	cuisine("bolivian", "Bolivian", /\bbolivian\b/i),
	cuisine("brazilian", "Brazilian", /\b(?:brazilian|churrascaria|rodizio)\b/i),
	cuisine("burger", "burger", /\bburgers?\b/i),
	cuisine("caribbean", "Caribbean", /\b(?:caribbean|jamaican|jerk\s+chicken)\b/i),
	cuisine("chicken", "chicken"),
	cuisine("chili", "chilli"),
	cuisine("croatian", "Croatian", /\bcroatian\b/i),
	cuisine("cuban", "Cuban", /\bcuban\b/i),
	{ ...cuisine("curry", "curry", /\b(?:curry|curries)\b/i), label: "curry houses" },
	cuisine("czech", "Czech", /\bczech\b(?!\s+(?:beers?|bar|pub))/i),
	cuisine("danish", "Danish", /\bdanish\b/i),
	cuisine("dumpling", "dumpling", /\b(?:dumplings?|dim\s+sum|gyoza)\b/i),
	cuisine("ethiopian", "Ethiopian", /\b(?:ethiopian|eritrean)\b/i),
	cuisine("european", "European", /\beuropean\b/i),
	cuisine("filipino", "Filipino", /\bfilipino\b/i),
	cuisine("fish", "fish", /\b(?:fish\s+restaurants?|seafood)\b/i),
	cuisine("fish_and_chips", "fish and chip", /\bfish\s*(?:and|&|n['’]?)\s*chips?\b/i),
	cuisine("friture", "friture"),
	cuisine("georgian", "Georgian", /\bgeorgian\s+(?:food|restaurants?|cuisine)\b/i),
	cuisine("german", "German", /\bgerman\b(?!\s+(?:beers?|bar|pub|beer\s+hall))/i),
	cuisine("hawaiian", "Hawaiian", /\b(?:hawaiian|poke)\b/i),
	cuisine("hungarian", "Hungarian", /\bhungarian\b/i),
	cuisine("indonesian", "Indonesian", /\bindonesian\b/i),
	cuisine("international", "international"),
	cuisine("irish", "Irish", /\birish\b(?!\s+(?:pubs?|bars?))/i),
	cuisine("jamaican", "Jamaican", /\bjamaican\b/i),
	cuisine("kebab", "kebab", /\bkebabs?\b/i),
	cuisine("latin_american", "Latin American", /\blatin(?:o|\s+american)\b/i),
	cuisine("malay", "Malay", /\bmalay\b/i),
	cuisine("malaysian", "Malaysian", /\bmalaysian\b/i),
	cuisine("mediterranean", "Mediterranean", /\bmediterranean\b/i),
	cuisine("moroccan", "Moroccan", /\b(?:moroccan|tagines?)\b/i),
	cuisine("nepalese", "Nepalese", /\b(?:nepal(?:ese|i))\b/i),
	cuisine("noodle", "noodle", /\bnoodles?\b/i),
	cuisine("oriental", "oriental"),
	cuisine("pakistani", "Pakistani", /\bpakistani\b/i),
	cuisine("persian", "Persian", /\b(?:persian|iranian)\b/i),
	cuisine("peruvian", "Peruvian", /\b(?:peruvian|ceviche)\b/i),
	cuisine("pita", "pitta"),
	cuisine("pizza", "pizza", /\bpizz(?:a|as|eria|erias)\b/i),
	cuisine("portuguese", "Portuguese", /\bportuguese\b/i),
	cuisine("ramen", "ramen", /\bramen\b/i),
	cuisine("regional", "regional"),
	cuisine("russian", "Russian", /\brussian\b/i),
	cuisine("sandwich", "sandwich"),
	cuisine("seafood", "seafood", /\b(?:seafood|oysters?|lobster)\b/i),
	cuisine("soup", "soup"),
	cuisine("tapas", "tapas", /\btapas\b/i),
	{ ...cuisine("steak_house", "steak", /\b(?:steaks?|steakhouses?|steak\s+houses?|grill\s+house)\b/i), label: "steakhouses" },
	cuisine("sushi", "sushi", /\bsushi\b/i),
	cuisine("swedish", "Swedish", /\bswedish\b/i),
	cuisine("syrian", "Syrian", /\bsyrian\b/i),
	cuisine("tacos", "taco", /\btacos?\b/i),
	cuisine("taiwanese", "Taiwanese", /\b(?:taiwanese|bao)\b/i),
	cuisine("tex-mex", "Tex-Mex", /\btex[\s-]?mex\b/i),
	cuisine("ukrainian", "Ukrainian", /\bukrainian\b/i),
	cuisine("uzbek", "Uzbek", /\buzbek\b/i),
	cuisine("vietnamese", "Vietnamese", /\b(?:vietnamese|pho|banh\s+mi)\b/i),
	cuisine("western", "Western"),
	cuisine("wings", "chicken wing", /\b(?:chicken\s+)?wings\b/i),
]);

/** Places to drink. Default Drinks search (no specific category) is all of these except the taproom. */
export const drinkTaxonomy: readonly TaxonomyCategory[] = Object.freeze([
	{ id: "catering.bar", type: "drinks", label: "bars", terms: /(?<!\b(?:darts?|games?|snack|salad|sushi|breakfast|pool|ping[\s-]?pong|shuffleboard|karaoke)\s+)\bbars?\b/i },
	{ id: "catering.pub", type: "drinks", label: "pubs", terms: /\b(?:pubs?|boozers?|gastropubs?|real\s+ale|pints?)\b/i },
	{ id: "catering.biergarten", type: "drinks", label: "beer gardens and beer halls", terms: /\b(?:biergartens?|beer\s+halls?)\b/i },
	{ id: "catering.taproom", type: "drinks", label: "taprooms and breweries", terms: /\b(?:tap\s*rooms?|brewer(?:y|ies)|brewpubs?|micro\s*brewer(?:y|ies))\b/i },
	{ id: "adult.nightclub", type: "drinks", label: "nightclubs", terms: /\b(?:clubbing|night\s*clubs?)\b/i },
]);

export const venueTaxonomy: readonly TaxonomyCategory[] = Object.freeze([...activityTaxonomy, ...cuisineTaxonomy, ...drinkTaxonomy]);
const taxonomyById = new Map(venueTaxonomy.map((entry) => [entry.id, entry]));

export function taxonomyCategory(id: string): TaxonomyCategory | undefined {
	return taxonomyById.get(id);
}

export function categoryLabel(id: string): string {
	return taxonomyById.get(id)?.label ?? id;
}

/** A Geoapify category from the taxonomy that a place's own (more specific) category falls under. */
export function taxonomyIdsForPlaceCategories(placeCategories: readonly string[]): string[] {
	const ids = new Set<string>();
	for (const category of placeCategories) {
		if (taxonomyById.has(category)) ids.add(category);
	}
	// Keep the most specific: drop a parent when one of its children is present.
	return venueTaxonomy.map(({ id }) => id).filter((id) => ids.has(id) &&
		![...ids].some((other) => other !== id && other.startsWith(`${id}.`)));
}

/** Map an OSM `cuisine` tag (e.g. "indian;curry") to restaurant categories in the taxonomy. */
export function cuisineCategoriesFromTag(value: unknown): string[] {
	if (typeof value !== "string") return [];
	const ids = value.toLowerCase().split(/[;,]/).map((part) => part.trim().replace(/\s+/g, "_"))
		.map((slug) => `catering.restaurant.${slug}`)
		.filter((id) => taxonomyById.get(id)?.type === "food");
	return [...new Set(ids)];
}

type TagRule = [key: RegExp, value: RegExp];

export interface VibeKeyword {
	id: string;
	label: string;
	/** Phrase rule for the no-AI parser. */
	terms: RegExp;
	/** Evidence on a place: its name, or OpenStreetMap tags (Geoapify `datasource.raw`). */
	name?: RegExp;
	tags?: TagRule[];
	/** Venue types the keyword implies when the description names no type at all. */
	implies?: VenueType[];
	/** Counts as a social game (enables the social-games search). */
	socialGame?: boolean;
}

const yes = /^(?:yes|designated|only|true|\d+)$/i;

/** Vibe and feature keywords: ranked on venue names and OSM tags, never sent to Geoapify as filters. */
export const vibeKeywords: readonly VibeKeyword[] = Object.freeze([
	{ id: "cocktails", label: "cocktails", terms: /\b(?:cocktails?|speakeasy|speakeasies)\b/i, name: /\b(?:cocktails?|mixolog\w*|speakeasy)\b/i, tags: [[/^(?:cocktails|drink:cocktail)$/, yes]], implies: ["drinks"] },
	{ id: "wine", label: "wine", terms: /\bwines?\b/i, name: /\b(?:wines?|vino|enoteca|vineyard)\b/i, tags: [[/^drink:wine$/, yes]], implies: ["drinks"] },
	{ id: "craft_beer", label: "craft beer", terms: /\b(?:craft\s+beers?|real\s+ales?|ipas?|craft\s+ale)\b/i, name: /\b(?:brew\w*|tap\s*room|ale\s*house|craft)\b/i, tags: [[/^(?:microbrewery|craft_beer|drink:craft_beer|real_ale|brewery)$/, /./]], implies: ["drinks"] },
	{ id: "gin", label: "gin", terms: /\bgin\b/i, name: /\bgin\b/i, tags: [[/^drink:gin$/, yes]], implies: ["drinks"] },
	{ id: "whisky", label: "whisky", terms: /\b(?:whiske?y|bourbon|scotch)\b/i, name: /\b(?:whiske?y|bourbon)\b/i, tags: [[/^drink:whisky$/, yes]], implies: ["drinks"] },
	{ id: "rooftop", label: "rooftop", terms: /\b(?:roof[\s-]?tops?|sky\s*bars?|terraces?|skyline|views?\s+(?:over|of|across)\s+(?:the\s+)?(?:city|town|river|skyline))\b/i, name: /\b(?:roof\w*|sky|terrace)\b/i, tags: [[/^(?:rooftop|roof_terrace|roof)$/, yes]] },
	{ id: "karaoke", label: "karaoke", terms: /\b(?:karaoke|sing(?:ing)?|sing[\s-]?alongs?|singalongs?)\b/i, name: /\b(?:karaoke|lucky\s+voice|sing)\b/i, tags: [[/^karaoke$/, yes], [/^(?:amenity|leisure)$/, /karaoke/i]], implies: ["drinks"] },
	{ id: "live_music", label: "live music", terms: /\b(?:live\s+(?:music|bands?|acts?|jazz)|gigs?|jazz)\b/i, name: /\b(?:live|jazz|music\s+hall|blues)\b/i, tags: [[/^live_music$/, yes], [/^music$/, /live/i]], implies: ["drinks"] },
	{ id: "dancing", label: "dancing", terms: /\b(?:danc(?:e|ing)|dancefloor|djs?|disco|boogie)\b/i, name: /\b(?:disco|dance|club)\b/i, tags: [[/^(?:dance|dancing|dancefloor)$/, yes]], implies: ["drinks"] },
	{ id: "private_room", label: "private room", terms: /\b(?:private\s+(?:rooms?|hire|dining|areas?|spaces?|booths?)|function\s+rooms?|exclusive\s+hire|our\s+own\s+(?:room|space|area))\b/i, name: /\b(?:private\s+dining|function)\b/i, tags: [[/^(?:private_room|function_room|private_dining)$/, yes]] },
	{ id: "darts", label: "darts", terms: /\b(?:darts?|dartboards?)\b/i, name: /\b(?:darts?|flight\s*club|oche)\b/i, tags: [[/^(?:sport|game)$/, /\bdarts\b/i], [/^(?:sport|game):darts$/, yes]], implies: ["activities"], socialGame: true },
	{ id: "shuffleboard", label: "shuffleboard", terms: /\bshuffleboard\b/i, name: /\bshuffle\w*/i, tags: [[/^(?:sport|game)$/, /shuffleboard/i], [/^(?:sport|game):shuffleboard$/, yes]], implies: ["activities"], socialGame: true },
	{ id: "pool", label: "pool and snooker", terms: /\b(?:pool\s+tables?|billiards?|snooker)\b/i, name: /\b(?:pool|snooker|billiards?|cue)\b/i, tags: [[/^(?:sport|game)$/, /\b(?:billiards|snooker|pool|8pool|9pool)\b/i], [/^(?:sport|game):(?:billiards|snooker|pool)$/, yes]], implies: ["activities"], socialGame: true },
	{ id: "table_tennis", label: "ping pong", terms: /\b(?:table\s+tennis|ping[\s-]?pong)\b/i, name: /\b(?:ping\s*pong|table\s+tennis|bounce)\b/i, tags: [[/^(?:sport|game)$/, /table_tennis/i], [/^(?:sport|game):table_tennis$/, yes]], implies: ["activities"], socialGame: true },
	{ id: "axe_throwing", label: "axe throwing", terms: /\baxe[\s-]?throw(?:ing)?\b/i, name: /\b(?:axe|hatchet)\w*/i, tags: [[/^sport$/, /axe/i]], implies: ["activities"], socialGame: true },
	{ id: "social_games", label: "social games", terms: /\b(?:social\s+games?|competitive\s+sociali[sz]ing|games\s+bars?|bar\s+games)\b/i, name: /\b(?:social|games?|arcade|lanes)\b/i, tags: [[/^(?:sport|game)$/, /\b(?:darts|billiards|snooker|pool|table_tennis|shuffleboard|bowling)\b/i]], implies: ["activities"], socialGame: true },
	{ id: "board_games", label: "board games", terms: /\bboard[\s-]?games?\b/i, name: /\b(?:board\s*games?|games?\s*caf[eé]|dice|meeple)\b/i, tags: [[/^(?:board_game|board_games)$/, yes]], implies: ["activities"] },
	{ id: "quiz", label: "quiz", terms: /\b(?:pub\s+)?quiz(?:zes)?\b/i, name: /\bquiz\b/i, tags: [[/^quiz$/, /./]], implies: ["drinks"] },
	{ id: "comedy", label: "comedy", terms: /\b(?:comedy|stand[\s-]?up|comedians?)\b/i, name: /\b(?:comedy|laugh\w*|jongleurs|comedians?)\b/i, tags: [[/^(?:theatre:genre|genre)$/, /comedy/i]], implies: ["activities"] },
	{ id: "karting", label: "go-karting", terms: /\b(?:go[\s-]?kart(?:s|ing)?|karting)\b/i, name: /\bkart\w*/i, tags: [[/^sport$/, /karting/i]], implies: ["activities"] },
	{ id: "sports_tv", label: "sports on TV", terms: /\b(?:sports?\s+(?:bars?|screens?|tvs?|on\s+tv)|watch(?:ing)?\s+the\s+(?:match|football|rugby|game))\b/i, name: /\bsports?\s+bar\b/i, tags: [[/^(?:sport:screen|screen|television|tv)$/, /yes|sport/i]], implies: ["drinks"] },
	{ id: "beer_garden", label: "beer garden", terms: /\b(?:beer\s+gardens?|outdoor\s+seating|outside\s+seating)\b/i, name: /\bgarden\b/i, tags: [[/^(?:beer_garden|outdoor_seating)$/, yes]], implies: ["drinks"] },
	{ id: "vegan", label: "vegan options", terms: /\b(?:vegans?|plant[\s-]based)\b/i, name: /\b(?:vegan|plant)\b/i, tags: [[/^diet:vegan$/, yes]] },
	{ id: "vegetarian", label: "vegetarian options", terms: /\b(?:vegetarians?|veggie)\b/i, name: /\b(?:veggie|vegetarian)\b/i, tags: [[/^diet:vegetarian$/, yes]] },
	{ id: "gluten_free", label: "gluten-free options", terms: /\b(?:gluten[\s-]?free|coeliacs?|celiacs?)\b/i, tags: [[/^diet:gluten_free$/, yes]] },
	{ id: "halal", label: "halal", terms: /\bhalal\b/i, name: /\bhalal\b/i, tags: [[/^diet:halal$/, yes]] },
	{ id: "fine_dining", label: "fine dining", terms: /\b(?:fine\s+dining|tasting\s+menus?|michelin|upmarket|upscale|posh|fancy\s+(?:restaurants?|places?|dinner|meal|venue|meal)|somewhere\s+fancy|something\s+fancy)\b/i, name: /\b(?:fine\s+dining|brasserie|grill\s+room)\b/i, tags: [[/^(?:michelin|stars)$/, /./]] },
	{ id: "bottomless_brunch", label: "bottomless brunch", terms: /\b(?:bottomless|brunch)\b/i, name: /\bbrunch\b/i, tags: [[/^brunch$/, yes]] },
	{ id: "wheelchair", label: "wheelchair accessible", terms: /\b(?:wheelchairs?|step[\s-]free|disabled\s+access|accessibility)\b/i, tags: [[/^wheelchair$/, /^(?:yes|designated)$/i]] },
]);
const keywordById = new Map(vibeKeywords.map((keyword) => [keyword.id, keyword]));

export function vibeKeyword(id: string): VibeKeyword | undefined {
	return keywordById.get(id);
}

/** Whether a place shows evidence of a keyword in its name or OpenStreetMap tags. */
export function placeHasKeyword(keywordId: string, name: string, raw: Record<string, unknown>): boolean {
	const keyword = keywordById.get(keywordId);
	if (!keyword) return false;
	if (keyword.name?.test(name)) return true;
	return (keyword.tags ?? []).some(([key, value]) => Object.entries(raw).some(([rawKey, rawValue]) =>
		key.test(rawKey) && (typeof rawValue === "string" || typeof rawValue === "number" || rawValue === true) && value.test(String(rawValue))));
}

/** Keywords a place's OSM tags (not its name) give evidence of, e.g. sport=darts → darts. */
export function keywordsFromPlaceTags(raw: Record<string, unknown>): string[] {
	return vibeKeywords.filter((keyword) => keyword.id !== "social_games" && placeHasKeyword(keyword.id, "", raw)).map(({ id }) => id);
}

/**
 * Well-known venues and chains (mostly UK), used when a "like X" venue cannot be found near the search
 * location and the model is unavailable. Also lets the no-AI parser recognise names written in lower case.
 */
export interface KnownVenue {
	name: string;
	match: RegExp;
	description: string;
	categories: string[];
	keywords: string[];
	types?: VenueType[];
}

export const knownVenues: readonly KnownVenue[] = Object.freeze([
	{ name: "Flight Club", match: /\bflight\s*club\b/i, description: "social darts bar", categories: [], keywords: ["darts", "social_games", "cocktails"] },
	{ name: "Puttshack", match: /\bputt\s*shack\b/i, description: "mini-golf bar", categories: ["entertainment.miniature_golf"], keywords: ["social_games", "cocktails"] },
	{ name: "Topgolf", match: /\btop\s*golf\b/i, description: "driving-range games venue", categories: [], keywords: ["social_games"] },
	{ name: "Swingers", match: /\bswingers\b/i, description: "crazy-golf bar", categories: ["entertainment.miniature_golf"], keywords: ["social_games", "cocktails"] },
	{ name: "Junkyard Golf", match: /\bjunkyard\s+golf\b/i, description: "crazy-golf bar", categories: ["entertainment.miniature_golf"], keywords: ["social_games", "cocktails"] },
	{ name: "Electric Shuffle", match: /\belectric\s+shuffle\b/i, description: "shuffleboard bar", categories: [], keywords: ["shuffleboard", "social_games", "cocktails"] },
	{ name: "Bounce", match: /\bbounce\b(?=.*\b(?:ping|pong|bar|like|similar)\b)|\b(?:like|similar\s+to)\s+bounce\b/i, description: "ping pong bar", categories: [], keywords: ["table_tennis", "social_games"] },
	{ name: "Boom Battle Bar", match: /\bboom\s+battle\s+bar\b/i, description: "games bar with axe throwing", categories: [], keywords: ["axe_throwing", "social_games", "cocktails"] },
	{ name: "Ballie Ballerson", match: /\bballie\s+ballerson\b/i, description: "ball-pit cocktail bar", categories: [], keywords: ["social_games", "cocktails"] },
	{ name: "Lane7", match: /\blane\s*7\b/i, description: "bowling and games bar", categories: ["entertainment.bowling_alley"], keywords: ["social_games", "karaoke"] },
	{ name: "All Star Lanes", match: /\ball\s+star\s+lanes\b/i, description: "bowling and cocktail bar", categories: ["entertainment.bowling_alley"], keywords: ["social_games", "cocktails"] },
	{ name: "Roxy Ball Room", match: /\broxy\s+(?:ball\s*room|lanes)\b/i, description: "bowling and games bar", categories: ["entertainment.bowling_alley"], keywords: ["social_games", "pool"] },
	{ name: "Hollywood Bowl", match: /\bhollywood\s+bowl\b/i, description: "ten-pin bowling", categories: ["entertainment.bowling_alley"], keywords: [] },
	{ name: "NQ64", match: /\bnq\s*64\b/i, description: "retro arcade bar", categories: ["entertainment.amusement_arcade"], keywords: ["social_games", "cocktails"] },
	{ name: "Four Quarters", match: /\bfour\s+quarters\b/i, description: "retro arcade bar", categories: ["entertainment.amusement_arcade"], keywords: ["social_games"] },
	{ name: "Clays", match: /\bclays\b(?=.*\b(?:bar|like|similar|shooting)\b)/i, description: "virtual clay-shooting bar", categories: [], keywords: ["social_games", "cocktails"] },
	{ name: "TeamSport", match: /\bteam\s*sport\b/i, description: "indoor go-karting", categories: ["sport.track"], keywords: ["karting"] },
	{ name: "Escape Hunt", match: /\bescape\s+hunt\b/i, description: "escape rooms", categories: ["entertainment.escape_game"], keywords: [] },
	{ name: "Lucky Voice", match: /\blucky\s+voice\b/i, description: "private karaoke bar", categories: ["catering.bar"], keywords: ["karaoke", "private_room"] },
	{ name: "The Comedy Store", match: /\bcomedy\s+store\b/i, description: "comedy club", categories: ["entertainment.culture.theatre"], keywords: ["comedy"] },
	{ name: "Everyman", match: /\beveryman\s+cinemas?\b/i, description: "boutique cinema", categories: ["entertainment.cinema"], keywords: [] },
	{ name: "Dishoom", match: /\bdishoom\b/i, description: "Bombay-style Indian restaurant", categories: ["catering.restaurant.indian"], keywords: ["cocktails"] },
	{ name: "Mowgli", match: /\bmowgli\b/i, description: "Indian street-food restaurant", categories: ["catering.restaurant.indian"], keywords: [] },
	{ name: "Wagamama", match: /\bwagamamas?\b/i, description: "pan-Asian noodle restaurant", categories: ["catering.restaurant.asian", "catering.restaurant.japanese", "catering.restaurant.noodle"], keywords: [] },
	{ name: "Yo! Sushi", match: /\byo!?\s*sushi\b/i, description: "conveyor-belt sushi", categories: ["catering.restaurant.sushi", "catering.restaurant.japanese"], keywords: [] },
	{ name: "Rosa's Thai", match: /\brosa['’]?s\s+thai\b/i, description: "Thai restaurant", categories: ["catering.restaurant.thai"], keywords: [] },
	{ name: "Tattu", match: /\btattu\b/i, description: "modern Chinese restaurant and bar", categories: ["catering.restaurant.chinese"], keywords: ["cocktails", "fine_dining"] },
	{ name: "Turtle Bay", match: /\bturtle\s+bay\b/i, description: "Caribbean restaurant and rum bar", categories: ["catering.restaurant.caribbean"], keywords: ["cocktails"] },
	{ name: "Wahaca", match: /\bwahaca\b/i, description: "Mexican street-food restaurant", categories: ["catering.restaurant.mexican"], keywords: [] },
	{ name: "Iberica", match: /\biberica\b/i, description: "Spanish tapas restaurant", categories: ["catering.restaurant.spanish", "catering.restaurant.tapas"], keywords: [] },
	{ name: "Pizza Express", match: /\bpizza\s*express\b/i, description: "pizza restaurant", categories: ["catering.restaurant.pizza", "catering.restaurant.italian"], keywords: [] },
	{ name: "Franco Manca", match: /\bfranco\s+manca\b/i, description: "sourdough pizza restaurant", categories: ["catering.restaurant.pizza", "catering.restaurant.italian"], keywords: [] },
	{ name: "Côte", match: /\bc[oô]te\s+brasserie\b/i, description: "French brasserie", categories: ["catering.restaurant.french"], keywords: [] },
	{ name: "Hawksmoor", match: /\bhawksmoor\b/i, description: "steakhouse", categories: ["catering.restaurant.steak_house"], keywords: ["fine_dining", "cocktails"] },
	{ name: "Gaucho", match: /\bgaucho\b/i, description: "Argentinian steakhouse", categories: ["catering.restaurant.steak_house", "catering.restaurant.argentinian"], keywords: ["fine_dining"] },
	{ name: "Miller & Carter", match: /\bmiller\s*(?:&|and)\s*carter\b/i, description: "steakhouse", categories: ["catering.restaurant.steak_house"], keywords: [] },
	{ name: "Nando's", match: /\bnando['’]?s\b/i, description: "peri-peri chicken restaurant", categories: ["catering.restaurant.chicken", "catering.restaurant.portuguese"], keywords: [] },
	{ name: "BrewDog", match: /\bbrew\s*dog\b/i, description: "craft beer bar", categories: ["catering.bar", "catering.taproom"], keywords: ["craft_beer"] },
	{ name: "Revolution", match: /\brevolution\s+bar\b|\brevs\b/i, description: "cocktail bar", categories: ["catering.bar"], keywords: ["cocktails", "dancing"] },
	{ name: "Revolución de Cuba", match: /\brevoluci[oó]n\s+de\s+cuba\b/i, description: "Cuban cocktail bar", categories: ["catering.bar"], keywords: ["cocktails", "live_music", "dancing"] },
	{ name: "Be At One", match: /\bbe\s+at\s+one\b/i, description: "cocktail bar", categories: ["catering.bar"], keywords: ["cocktails"] },
	{ name: "Slug & Lettuce", match: /\bslug\s*(?:&|and)\s*lettuce\b/i, description: "cocktail bar", categories: ["catering.bar"], keywords: ["cocktails", "bottomless_brunch"] },
	{ name: "Wetherspoons", match: /\b(?:j\.?\s*d\.?\s*)?wetherspoons?\b|\bspoons\b/i, description: "pub", categories: ["catering.pub"], keywords: [] },
]);

/**
 * Towns, cities and well-known areas (UK-first), matched against a lower-cased, punctuation-free name.
 * "Somewhere like Shoreditch" describes an area, so it is never looked up as an example venue.
 */
export const commonPlaceNames = new RegExp(`^(?:${[
	"london", "manchester", "birmingham", "leeds", "liverpool", "glasgow", "edinburgh", "bristol", "sheffield", "newcastle",
	"newcastle upon tyne", "nottingham", "leicester", "cardiff", "belfast", "brighton", "southampton", "portsmouth", "oxford",
	"cambridge", "york", "bath", "coventry", "reading", "milton keynes", "aberdeen", "dundee", "swansea", "exeter", "norwich",
	"bournemouth", "plymouth", "hull", "derby", "stoke", "sunderland", "wolverhampton", "preston", "bradford", "salford",
	"chester", "durham", "lancaster", "leamington", "cheltenham", "gloucester", "ipswich", "luton", "northampton",
	"peterborough", "watford", "wakefield", "harrogate", "huddersfield", "middlesbrough", "blackpool", "bolton", "stockport",
	"dublin", "paris", "amsterdam", "berlin", "barcelona", "madrid", "rome", "new york", "las vegas", "vegas",
	"shoreditch", "soho", "camden", "mayfair", "covent garden", "clerkenwell", "islington", "hackney", "dalston", "brixton",
	"peckham", "clapham", "battersea", "canary wharf", "city of london", "southwark", "borough", "bermondsey", "kings cross",
	"king s cross", "marylebone", "fitzrovia", "holborn", "westminster", "kensington", "chelsea", "notting hill", "greenwich",
	"stratford", "hoxton", "whitechapel", "spitalfields", "waterloo", "bloomsbury", "leicester square", "piccadilly",
	"piccadilly circus", "west end", "east end", "south bank", "northern quarter", "ancoats", "spinningfields", "deansgate",
	"digbeth", "jewellery quarter", "the lanes", "city centre", "town centre", "the city", "town", "downtown", "the high street", "high street",
].join("|")})(?:\\s+(?:area|centre|center|way))?$`);
