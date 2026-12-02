import type { AnchorHTMLAttributes, MouseEvent } from "react";
import { isPlainLeftClick, navigate } from "../lib/router";

export interface LinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
	/** Same-origin path, e.g. `/p/123/venues`. */
	to: string;
	replace?: boolean;
	/** Scroll to top after navigating (default true). */
	scroll?: boolean;
}

/** An anchor that navigates client-side for plain clicks and behaves normally otherwise. */
export function Link({ to, replace, scroll, onClick, ...props }: LinkProps) {
	const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
		onClick?.(event);
		if (!isPlainLeftClick(event) || props.target === "_blank") return;
		event.preventDefault();
		navigate(to, { replace, scroll });
	};
	return <a href={to} onClick={handleClick} {...props} />;
}
