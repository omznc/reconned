export const routing = {
	locales: ["en", "bs", "sr"],
	defaultLocale: "bs",
	localePrefix: "as-needed",
} as const;

/** The hreflang `x-default` target: a visitor with no matching language gets English, not the site default. */
export const X_DEFAULT_LOCALE = "en";

/** The platform serves Bosnia and Herzegovina; use-intl needs a zone to format dates without a warning. */
export const DEFAULT_TIME_ZONE = "Europe/Sarajevo";
