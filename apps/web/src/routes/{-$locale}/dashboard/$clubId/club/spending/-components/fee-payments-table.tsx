"use client";

import { Trash2 } from "lucide-react";
import { useExtracted, useLocale } from "next-intl";
import { toast } from "sonner";
import { GenericDataTable } from "@/components/generic-data-table";
import { formatDate } from "@/components/redesign/format-event-date";
import { useConfirm } from "@/components/ui/alert-dialog-provider";
import { Button } from "@/components/ui/button";
import { useRouter } from "@/i18n/navigation";
import apiClient from "@/lib/api/api.client";
import type { ApiResponse } from "@/lib/api/api-type-helpers";
import { feePeriodLabel } from "@/lib/fee-period";

type FeePayment = ApiResponse<"/api/clubs/{id}/fee-payments", "get">["payments"][number];

interface FeePaymentsTableProps {
	clubId: string;
	payments: FeePayment[];
	totalPages: number;
}

export function FeePaymentsTable({ clubId, payments, totalPages }: FeePaymentsTableProps) {
	const t = useExtracted();
	const locale = useLocale();
	const router = useRouter();
	const confirm = useConfirm();

	const handleDelete = async (payment: FeePayment) => {
		const confirmed = await confirm({
			title: t("Delete payment"),
			body: t(
				"Are you sure you want to delete this payment? The previous expiry date of the member is restored.",
			),
			actionButton: t("Delete"),
			actionButtonVariant: "destructive",
			cancelButton: t("Cancel"),
		});
		if (!confirmed) {
			return;
		}
		const { error } = await apiClient.DELETE("/api/clubs/{id}/fee-payments/{paymentId}", {
			params: { path: { id: clubId, paymentId: payment.id } },
		});
		if (error) {
			toast.error(error.error || t("Error while deleting payment"));
			return;
		}
		toast.success(t("Payment successfully deleted"));
		router.refresh();
	};

	return (
		<GenericDataTable
			data={payments}
			totalPages={totalPages}
			pageParam="paymentsPage"
			hideSearch={true}
			columns={[
				{
					key: "user.name",
					header: t("Member"),
					cellConfig: { variant: "custom", component: (_, row) => row.user?.name ?? "-" },
				},
				{
					key: "periodStart",
					header: t("Period"),
					cellConfig: {
						variant: "custom",
						component: (_, row) => feePeriodLabel(row.periodStart, row.periodEnd),
					},
				},
				{
					key: "planName",
					header: t("Fee plan"),
					cellConfig: { variant: "custom", component: (value) => value ?? "-" },
				},
				{
					key: "amount",
					header: t("Amount (KM)"),
					cellConfig: { variant: "custom", component: (value: number) => `${value.toFixed(2)} KM` },
				},
				{
					key: "method",
					header: t("Method"),
					cellConfig: {
						variant: "custom",
						component: (value: string) => (value === "cash" ? t("Cash") : t("Bank transfer")),
					},
				},
				{
					key: "paidAt",
					header: t("Paid on"),
					cellConfig: { variant: "custom", component: (value: string) => formatDate(value, locale) },
				},
				{
					key: "actions",
					header: t("Actions"),
					cellConfig: {
						variant: "custom",
						component: (_, row) => (
							<Button variant="ghost" size="sm" onClick={() => handleDelete(row)}>
								<Trash2 className="size-4 text-destructive" />
								<span className="sr-only">{t("Delete")}</span>
							</Button>
						),
					},
				},
			]}
		/>
	);
}
