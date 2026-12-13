"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useExtracted } from "next-intl";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import * as z from "zod";
import { useConfirm } from "@/components/ui/alert-dialog-provider";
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
import { useRouter } from "@/i18n/navigation";
import apiClient from "@/lib/api/api.client";
import type { ApiResponse } from "@/lib/api/api-type-helpers";

type FeePlan = ApiResponse<"/api/clubs/{id}/fee-plans", "get">["plans"][number];

interface FeePlanDialogProps {
	clubId: string;
	// A null plan means a new plan.
	plan: FeePlan | null;
	onClose: () => void;
}

function FeePlanDialog({ clubId, plan, onClose }: FeePlanDialogProps) {
	const t = useExtracted();
	const router = useRouter();

	const planSchema = z.object({
		name: z
			.string()
			.min(1, { message: t("Name is required") })
			.max(60, { message: t("Name must be at most 60 characters") }),
		period: z.enum(["YEAR", "HALF_YEAR"]),
		amount: z
			.number()
			.gt(0, { message: t("Amount must be more than 0") })
			.max(100000, { message: t("Amount must be at most 100000") }),
	});

	type PlanFormValues = z.infer<typeof planSchema>;

	const form = useForm<PlanFormValues>({
		resolver: zodResolver(planSchema),
		defaultValues: { name: plan?.name ?? "", period: plan?.period ?? "YEAR", amount: plan?.amount ?? 0 },
	});

	async function onSubmit(values: PlanFormValues) {
		const params = { path: { id: clubId, planId: plan?.id ?? "" } };
		const { error } = plan
			? await apiClient.PUT("/api/clubs/{id}/fee-plans/{planId}", { params, body: values })
			: await apiClient.POST("/api/clubs/{id}/fee-plans", { params: { path: { id: clubId } }, body: values });
		if (error) {
			toast.error(error.error || t("Error while saving fee plan"));
			return;
		}
		toast.success(t("Fee plan saved"));
		router.refresh();
		onClose();
	}

	return (
		<Credenza open={true} onOpenChange={(isOpen) => !isOpen && onClose()}>
			<CredenzaContent>
				<CredenzaHeader>
					<CredenzaTitle>{plan ? t("Edit fee plan") : t("Add fee plan")}</CredenzaTitle>
				</CredenzaHeader>
				<CredenzaBody>
					<Form {...form}>
						<form onSubmit={form.handleSubmit(onSubmit)} className="grid gap-4">
							<FormField
								control={form.control}
								name="name"
								render={({ field }) => (
									<FormItem>
										<FormLabel>{t("Name")}</FormLabel>
										<FormControl>
											<Input maxLength={60} {...field} />
										</FormControl>
										<FormMessage />
									</FormItem>
								)}
							/>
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
						</form>
					</Form>
				</CredenzaBody>
				<CredenzaFooter>
					<Button type="button" variant="outline" onClick={onClose}>
						{t("Cancel")}
					</Button>
					<Button type="submit" disabled={form.formState.isSubmitting} onClick={form.handleSubmit(onSubmit)}>
						{t("Save")}
					</Button>
				</CredenzaFooter>
			</CredenzaContent>
		</Credenza>
	);
}

interface FeePlansProps {
	clubId: string;
	plans: FeePlan[];
}

export function FeePlans({ clubId, plans }: FeePlansProps) {
	const t = useExtracted();
	const router = useRouter();
	const confirm = useConfirm();
	// undefined: dialog closed. null: new plan. Plan: edit that plan.
	const [editing, setEditing] = useState<FeePlan | null | undefined>(undefined);

	const handleDelete = async (plan: FeePlan) => {
		const confirmed = await confirm({
			title: t("Delete fee plan"),
			body: t("Are you sure you want to delete this fee plan? Recorded payments keep their data."),
			actionButton: t("Delete"),
			actionButtonVariant: "destructive",
			cancelButton: t("Cancel"),
		});
		if (!confirmed) {
			return;
		}
		const { error } = await apiClient.DELETE("/api/clubs/{id}/fee-plans/{planId}", {
			params: { path: { id: clubId, planId: plan.id } },
		});
		if (error) {
			toast.error(error.error || t("Error while deleting fee plan"));
			return;
		}
		toast.success(t("Fee plan deleted"));
		router.refresh();
	};

	return (
		<div className="space-y-2">
			<div className="flex items-center justify-between">
				<h4 className="font-semibold">{t("Fee plans")}</h4>
				<Button variant="outline" size="sm" onClick={() => setEditing(null)}>
					<Plus className="size-4" />
					{t("Add fee plan")}
				</Button>
			</div>
			{plans.length === 0 ? (
				<p className="text-sm text-muted-foreground">{t("No fee plans yet")}</p>
			) : (
				<ul className="divide-y rounded-md border">
					{plans.map((plan) => (
						<li key={plan.id} className="flex items-center justify-between gap-2 p-3">
							<div>
								<div className="font-medium">{plan.name}</div>
								<div className="text-sm text-muted-foreground">
									{plan.period === "YEAR" ? t("Year") : t("Half-year")} - {plan.amount.toFixed(2)} KM
								</div>
							</div>
							<div className="flex gap-1">
								<Button variant="ghost" size="sm" onClick={() => setEditing(plan)}>
									<Pencil className="size-4" />
									<span className="sr-only">{t("Edit")}</span>
								</Button>
								<Button variant="ghost" size="sm" onClick={() => handleDelete(plan)}>
									<Trash2 className="size-4 text-destructive" />
									<span className="sr-only">{t("Delete")}</span>
								</Button>
							</div>
						</li>
					))}
				</ul>
			)}
			{editing !== undefined && (
				<FeePlanDialog clubId={clubId} plan={editing} onClose={() => setEditing(undefined)} />
			)}
		</div>
	);
}
