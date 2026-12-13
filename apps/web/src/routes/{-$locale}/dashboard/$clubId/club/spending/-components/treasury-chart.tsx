"use client";

import { useExtracted, useLocale } from "next-intl";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { toIntlLocale } from "@/lib/intl-locale";

interface TreasuryChartProps {
	months: { month: number; fees: number; events: number; expenses: number }[];
}

export function TreasuryChart({ months }: TreasuryChartProps) {
	const t = useExtracted();
	const locale = useLocale();
	const monthName = new Intl.DateTimeFormat(toIntlLocale(locale), { month: "short", timeZone: "UTC" });
	const chartConfig = {
		income: { label: t("Income"), color: "hsl(142.1 76.2% 36.3%)" },
		expenses: { label: t("Expenses"), color: "hsl(346.8 77.2% 49.8%)" },
	} satisfies ChartConfig;
	const data = months.map((item) => ({
		month: monthName.format(Date.UTC(2000, item.month - 1, 1)),
		income: item.fees + item.events,
		expenses: item.expenses,
	}));

	return (
		<ChartContainer config={chartConfig} className="h-[260px] w-full">
			<BarChart data={data} accessibilityLayer>
				<CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
				<XAxis dataKey="month" className="text-xs" />
				<YAxis className="text-xs" />
				<Bar dataKey="income" name={t("Income")} fill="var(--color-income)" radius={4} />
				<Bar dataKey="expenses" name={t("Expenses")} fill="var(--color-expenses)" radius={4} />
				<ChartTooltip content={<ChartTooltipContent />} />
			</BarChart>
		</ChartContainer>
	);
}
