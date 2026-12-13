import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { useExtracted } from "next-intl";
import * as z from "zod";
import { LoadingPage } from "@/components/loading-page";
import { NotFoundPage } from "@/components/not-found-page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import apiServer from "@/lib/api/api";
import { parsePaging, tableSearchSchema } from "@/routes/{-$locale}/dashboard/$clubId/-lib/table-search";
import { FeePaymentsTable } from "@/routes/{-$locale}/dashboard/$clubId/club/spending/-components/fee-payments-table";
import { FeePlans } from "@/routes/{-$locale}/dashboard/$clubId/club/spending/-components/fee-plans";
import { PurchasesTable } from "@/routes/{-$locale}/dashboard/$clubId/club/spending/-components/purchases-table";
import { AddPurchaseModal } from "@/routes/{-$locale}/dashboard/$clubId/club/spending/-components/spending.form";
import { TreasuryChart } from "@/routes/{-$locale}/dashboard/$clubId/club/spending/-components/treasury-chart";

const text = z.coerce.string().optional();

const spendingSearchSchema = tableSearchSchema
	.pick({ page: true, perPage: true })
	.extend({ year: text, paymentsPage: text });

const getTreasuryFn = createServerFn({ method: "GET" })
	.validator(spendingSearchSchema.extend({ clubId: z.string() }))
	.handler(async ({ data }) => {
		const path = { id: data.clubId };
		const year = data.year ? Number(data.year) : undefined;
		const { currentPage, pageSize } = parsePaging(data.page, data.perPage);
		const payments = parsePaging(data.paymentsPage, data.perPage);
		const [purchases, treasury, plans, feePayments] = await Promise.all([
			apiServer.GET("/api/clubs/{id}/purchases", {
				params: { path, query: { page: currentPage, perPage: pageSize } },
			}),
			apiServer.GET("/api/clubs/{id}/treasury", { params: { path, query: { year } } }),
			apiServer.GET("/api/clubs/{id}/fee-plans", { params: { path } }),
			apiServer.GET("/api/clubs/{id}/fee-payments", {
				params: {
					path,
					query: { year, page: payments.currentPage, perPage: payments.pageSize },
				},
			}),
		]);
		return {
			pageSize,
			purchases: purchases.data?.purchases || [],
			totalPurchases: purchases.data?.pagination.total || 0,
			treasury: treasury.data ?? null,
			plans: plans.data?.plans || [],
			payments: feePayments.data?.payments || [],
			paymentsTotalPages: feePayments.data?.pagination.totalPages || 1,
		};
	});

export const Route = createFileRoute("/{-$locale}/dashboard/$clubId/club/spending/")({
	validateSearch: spendingSearchSchema,
	loaderDeps: ({ search }) => ({ search }),
	loader: ({ params, deps }) => getTreasuryFn({ data: { clubId: params.clubId, ...deps.search } }),
	pendingComponent: LoadingPage,
	notFoundComponent: NotFoundPage,
	component: SpendingPage,
});

function formatKm(value: number) {
	return `${value.toFixed(2)} KM`;
}

function SpendingPage() {
	const t = useExtracted();
	const { clubId } = Route.useParams();
	const navigate = Route.useNavigate();
	const data = Route.useLoaderData();
	const { treasury } = data;

	const stats = treasury
		? [
				{ label: t("Fee income"), value: treasury.totals.fees },
				{ label: t("Event income"), value: treasury.totals.events },
				{ label: t("Expenses"), value: treasury.totals.expenses },
				{ label: t("Balance"), value: treasury.totals.balance },
			]
		: [];

	return (
		<div className="space-y-6">
			<div className="flex items-center justify-between">
				<h3 className="text-lg font-semibold">{t("Treasury")}</h3>
				{treasury && (
					<Select
						value={String(treasury.year)}
						onValueChange={(year) =>
							navigate({ search: (prev) => ({ ...prev, year, paymentsPage: undefined }) })
						}
					>
						<SelectTrigger className="w-[120px]" aria-label={t("Year")}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{treasury.years.map((year) => (
								<SelectItem key={year} value={String(year)}>
									{year}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				)}
			</div>

			<div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
				{stats.map((stat) => (
					<Card key={stat.label}>
						<CardHeader>
							<CardTitle className="text-sm font-medium text-muted-foreground">{stat.label}</CardTitle>
						</CardHeader>
						<CardContent className="text-2xl font-semibold">{formatKm(stat.value)}</CardContent>
					</Card>
				))}
			</div>

			{treasury && <TreasuryChart months={treasury.months} />}

			<section className="space-y-2">
				<h4 className="font-semibold">{t("Membership payments")}</h4>
				<FeePaymentsTable clubId={clubId} payments={data.payments} totalPages={data.paymentsTotalPages} />
			</section>

			<FeePlans clubId={clubId} plans={data.plans} />

			<section className="space-y-2">
				<div className="flex items-center justify-between">
					<h4 className="font-semibold">{t("Expenses")}</h4>
					<AddPurchaseModal />
				</div>
				<PurchasesTable
					purchases={data.purchases}
					totalPurchases={data.totalPurchases}
					pageSize={data.pageSize}
				/>
			</section>
		</div>
	);
}
