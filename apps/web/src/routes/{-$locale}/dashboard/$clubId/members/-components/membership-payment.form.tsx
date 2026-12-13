"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useExtracted, useLocale } from "next-intl";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import * as z from "zod";
import { formatDate } from "@/components/redesign/format-event-date";
import { Button } from "@/components/ui/button";
import {
	Credenza,
	CredenzaBody,
	CredenzaContent,
	CredenzaFooter,
	CredenzaHeader,
	CredenzaTitle,
} from "@/components/ui/credenza";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useRouter } from "@/i18n/navigation";
import apiClient from "@/lib/api/api.client";
import type { ApiResponse } from "@/lib/api/api-type-helpers";

type FeePlan = ApiResponse<"/api/clubs/{id}/fee-plans", "get">["plans"][number];

const CUSTOM_PLAN = "custom";

interface MembershipPaymentFormProps {
	clubId: string;
	membership: { id: string; userName: string; endDate: string | null };
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

export function MembershipPaymentForm({ clubId, membership, open, onOpenChange }: MembershipPaymentFormProps) {
	const t = useExtracted();
	const locale = useLocale();
	const router = useRouter();
	const [plans, setPlans] = useState<FeePlan[]>([]);
	const [isLoading, setIsLoading] = useState(false);
	const currentYear = new Date().getFullYear();

	const paymentSchema = z.object({
		planId: z.string(),
		period: z.enum(["YEAR", "HALF_YEAR"]),
		year: z.string(),
		half: z.enum(["1", "2"]),
		amount: z
			.number()
			.min(0, { message: t("Amount must be at least 0") })
			.max(100000, { message: t("Amount must be at most 100000") }),
		method: z.enum(["cash", "bank"]),
		note: z
			.string()
			.max(500, { message: t("Note must be at most 500 characters") })
			.optional(),
	});

	type PaymentFormValues = z.infer<typeof paymentSchema>;

	const form = useForm<PaymentFormValues>({
		resolver: zodResolver(paymentSchema),
		defaultValues: {
			planId: CUSTOM_PLAN,
			period: "YEAR",
			year: String(currentYear),
			half: "1",
			amount: 0,
			method: "cash",
			note: "",
		},
	});

	// Load the plans of the club when the dialog opens.
	useEffect(() => {
		if (!open) {
			return;
		}
		apiClient.GET("/api/clubs/{id}/fee-plans", { params: { path: { id: clubId } } }).then(({ data, error }) => {
			if (error || !data) {
				toast.error(t("Could not load fee plans"));
				return;
			}
			setPlans(data.plans);
		});
	}, [open, clubId]);

	const [period, year, half] = form.watch(["period", "year", "half"]);
	const endsOnJune = period === "HALF_YEAR" && half === "1";
	const periodEnd = `${year}-${endsOnJune ? "06-30" : "12-31"}T12:00:00Z`;
	// The server keeps a later end date. A member with no end date gets the period end.
	const currentEnd = membership.endDate;
	const laterEnd = currentEnd && new Date(currentEnd) > new Date(periodEnd) ? currentEnd : periodEnd;
	const paidUntil = formatDate(laterEnd, locale);

	const handlePlanChange = (planId: string) => {
		form.setValue("planId", planId);
		const plan = plans.find((item) => item.id === planId);
		if (plan) {
			form.setValue("period", plan.period);
			form.setValue("amount", plan.amount);
		}
	};

	async function onSubmit(values: PaymentFormValues) {
		setIsLoading(true);
		try {
			const { error } = await apiClient.POST("/api/clubs/{id}/members/{memberId}/payments", {
				params: { path: { id: clubId, memberId: membership.id } },
				body: {
					feePlanId: values.planId === CUSTOM_PLAN ? undefined : values.planId,
					period: values.period,
					year: Number(values.year),
					half: values.period === "HALF_YEAR" ? (Number(values.half) as 1 | 2) : undefined,
					amount: values.amount,
					method: values.method,
					note: values.note || undefined,
				},
			});
			if (error) {
				toast.error(error.error || t("There was an error while recording the payment"));
				return;
			}
			toast.success(t("Payment recorded for {user}", { user: membership.userName }));
			router.refresh();
			onOpenChange(false);
		} catch {
			toast.error(t("There was an error while recording the payment"));
		} finally {
			setIsLoading(false);
		}
	}

	return (
		<Credenza open={open} onOpenChange={onOpenChange}>
			<CredenzaContent>
				<CredenzaHeader>
					<CredenzaTitle>{t("Record payment")}</CredenzaTitle>
					<p className="text-sm text-muted-foreground">
						{t("Record a membership payment for {user}", { user: membership.userName })}
					</p>
				</CredenzaHeader>
				<CredenzaBody>
					<Form {...form}>
						<form onSubmit={form.handleSubmit(onSubmit)} className="grid gap-4">
							<FormField
								control={form.control}
								name="planId"
								render={({ field }) => (
									<FormItem>
										<FormLabel>{t("Fee plan")}</FormLabel>
										<Select value={field.value} onValueChange={handlePlanChange}>
											<SelectTrigger className="w-full">
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												<SelectItem value={CUSTOM_PLAN}>{t("Custom")}</SelectItem>
												{plans.map((plan) => (
													<SelectItem key={plan.id} value={plan.id}>
														{plan.name}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
									</FormItem>
								)}
							/>
							<div className="grid grid-cols-2 gap-4">
								<FormField
									control={form.control}
									name="period"
									render={({ field }) => (
										<FormItem>
											<FormLabel>{t("Period")}</FormLabel>
											<Select value={field.value} onValueChange={field.onChange}>
												<SelectTrigger className="w-full">
													<SelectValue />
												</SelectTrigger>
												<SelectContent>
													<SelectItem value="YEAR">{t("Year")}</SelectItem>
													<SelectItem value="HALF_YEAR">{t("Half-year")}</SelectItem>
												</SelectContent>
											</Select>
										</FormItem>
									)}
								/>
								<FormField
									control={form.control}
									name="year"
									render={({ field }) => (
										<FormItem>
											<FormLabel>{t("Year")}</FormLabel>
											<Select value={field.value} onValueChange={field.onChange}>
												<SelectTrigger className="w-full">
													<SelectValue />
												</SelectTrigger>
												<SelectContent>
													{[currentYear - 1, currentYear, currentYear + 1].map((item) => (
														<SelectItem key={item} value={String(item)}>
															{item}
														</SelectItem>
													))}
												</SelectContent>
											</Select>
										</FormItem>
									)}
								/>
							</div>
							{period === "HALF_YEAR" && (
								<FormField
									control={form.control}
									name="half"
									render={({ field }) => (
										<FormItem>
											<FormLabel>{t("Half")}</FormLabel>
											<Select value={field.value} onValueChange={field.onChange}>
												<SelectTrigger className="w-full">
													<SelectValue />
												</SelectTrigger>
												<SelectContent>
													<SelectItem value="1">{t("First half")}</SelectItem>
													<SelectItem value="2">{t("Second half")}</SelectItem>
												</SelectContent>
											</Select>
										</FormItem>
									)}
								/>
							)}
							<p className="text-sm font-medium">{t("Paid until: {date}", { date: paidUntil })}</p>
							<div className="grid grid-cols-2 gap-4">
								<FormField
									control={form.control}
									name="amount"
									render={({ field }) => (
										<FormItem>
											<FormLabel>{t("Amount (KM)")}</FormLabel>
											<FormControl>
												<Input
													type="number"
													inputMode="decimal"
													min={0}
													max={100000}
													step="0.01"
													name={field.name}
													ref={field.ref}
													onBlur={field.onBlur}
													value={field.value}
													onChange={(event) => field.onChange(event.target.valueAsNumber)}
												/>
											</FormControl>
											<FormMessage />
										</FormItem>
									)}
								/>
								<FormField
									control={form.control}
									name="method"
									render={({ field }) => (
										<FormItem>
											<FormLabel>{t("Method")}</FormLabel>
											<Select value={field.value} onValueChange={field.onChange}>
												<SelectTrigger className="w-full">
													<SelectValue />
												</SelectTrigger>
												<SelectContent>
													<SelectItem value="cash">{t("Cash")}</SelectItem>
													<SelectItem value="bank">{t("Bank transfer")}</SelectItem>
												</SelectContent>
											</Select>
										</FormItem>
									)}
								/>
							</div>
							<FormField
								control={form.control}
								name="note"
								render={({ field }) => (
									<FormItem>
										<FormLabel>{t("Note (optional)")}</FormLabel>
										<FormControl>
											<Textarea maxLength={500} {...field} />
										</FormControl>
										<FormMessage />
									</FormItem>
								)}
							/>
						</form>
					</Form>
				</CredenzaBody>
				<CredenzaFooter>
					<Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
						{t("Cancel")}
					</Button>
					<Button type="submit" disabled={isLoading} onClick={form.handleSubmit(onSubmit)}>
						{isLoading ? t("Saving...") : t("Save")}
					</Button>
				</CredenzaFooter>
			</CredenzaContent>
		</Credenza>
	);
}
