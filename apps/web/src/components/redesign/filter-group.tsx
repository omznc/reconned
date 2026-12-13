import { ChevronDown } from "lucide-react";
import { useExtracted } from "next-intl";
import type { ReactNode } from "react";
import { Children, isValidElement, useId, useState } from "react";
import { AdaptiveSelect } from "@/components/redesign/adaptive-select";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";

/** A longer group shows this many items until the user asks for all. */
const COLLAPSED_ITEMS = 6;

/** A checked filter stays visible in a collapsed list, so the sidebar never hides an active filter. */
function isChecked(item: ReturnType<typeof Children.toArray>[number]) {
	return isValidElement<{ checked?: boolean }>(item) && item.props.checked === true;
}

interface FilterGroupProps {
	title: string;
	children: ReactNode;
	className?: string;
}

/** A titled group of filter controls. It collapses, and a long list shows only its first items. */
export function FilterGroup({ title, children, className }: FilterGroupProps) {
	const t = useExtracted();
	const [showAll, setShowAll] = useState(false);
	const items = Children.toArray(children);
	const hidden = items.length - COLLAPSED_ITEMS;
	// One spare item is not worth a button.
	const truncate = hidden > 1 && !showAll;

	if (items.length === 0) {
		return null;
	}

	return (
		<details open={true} className={cn("group/filter min-w-0", className)}>
			<summary className="flex cursor-pointer list-none items-center gap-1.5 text-[13px] font-medium [&::-webkit-details-marker]:hidden">
				<ChevronDown
					aria-hidden={true}
					className="size-3.5 -rotate-90 text-muted-foreground transition-transform group-open/filter:rotate-0 motion-reduce:transition-none"
				/>
				{title}
			</summary>
			<fieldset aria-label={title} className="m-0 mt-3 flex min-w-0 flex-col gap-2 border-0 p-0">
				{truncate ? items.filter((item, index) => index < COLLAPSED_ITEMS || isChecked(item)) : items}
				{hidden > 1 ? (
					<button
						type="button"
						onClick={() => setShowAll((value) => !value)}
						className="self-start text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
					>
						{showAll ? t("Show less") : t("Show all ({count})", { count: String(items.length) })}
					</button>
				) : null}
			</fieldset>
		</details>
	);
}

interface FacetCheckboxProps {
	label: string;
	/** A missing count hides the badge. */
	count?: number | null;
	checked: boolean;
	onCheckedChange: (checked: boolean) => void;
	disabled?: boolean;
}

/** A checkbox with a facet count. The sidebar and the sheet can both show one, so the id is unique. */
export function FacetCheckbox({ label, count, checked, onCheckedChange, disabled }: FacetCheckboxProps) {
	const id = useId();
	return (
		<div className="flex items-center justify-between gap-2 text-[13px] leading-5">
			<div className="flex min-w-0 items-center gap-2">
				<Checkbox
					id={id}
					checked={checked}
					disabled={disabled}
					onCheckedChange={(next) => onCheckedChange(next === true)}
				/>
				<label htmlFor={id} className="min-w-0 cursor-pointer truncate">
					{label}
				</label>
			</div>
			{count === null || count === undefined ? null : (
				<span className="rounded-full bg-secondary px-[7px] py-px text-[11px] leading-4 text-muted-foreground tabular-nums">
					{count}
				</span>
			)}
		</div>
	);
}

interface FilterSelectProps {
	label: string;
	value: string;
	onChange: (value: string) => void;
	/** The text of the empty option, for example "Any city". */
	placeholder: string;
	options: { value: string; label: string }[];
}

/** A labelled native select for a filter with many values. */
export function FilterSelect({ label, value, onChange, placeholder, options }: FilterSelectProps) {
	const id = useId();
	return (
		<div className="flex min-w-0 flex-col gap-2">
			<span id={id} className="text-[13px] font-medium">
				{label}
			</span>
			<AdaptiveSelect
				value={value}
				onValueChange={onChange}
				options={options}
				placeholder={placeholder}
				aria-labelledby={id}
				triggerClassName="w-full min-w-0 px-2.5 py-0 text-[13px]"
				nativeClassName="h-9 w-full min-w-0 rounded-md border border-input bg-background px-2.5 text-[13px] text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
			/>
		</div>
	);
}
