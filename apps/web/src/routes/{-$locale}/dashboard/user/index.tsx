import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { Eye, Pencil } from "lucide-react";
import { useExtracted, useLocale } from "next-intl";
import * as z from "zod";
import { ErrorPage } from "@/components/error-page";
import { LoadingPage } from "@/components/loading-page";
import { NotFoundPage } from "@/components/not-found-page";
import { UserOverview } from "@/components/overviews/user-overview";
import { formatDate } from "@/components/redesign/format-event-date";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import apiServer from "@/lib/api/api";
import { feePeriodLabel } from "@/lib/fee-period";
import { fetchUserReviews } from "@/lib/server/user-page";

const getUserFn = createServerFn({ method: "GET" })
	.validator(z.object({ userId: z.string() }))
	.handler(async ({ data }) => {
		const { data: userFromDb, error } = await apiServer.GET("/api/users/{id}", {
			params: { path: { id: data.userId } },
		});
		if (error || !userFromDb) {
			return null;
		}
		const [{ data: feePayments }, reviews] = await Promise.all([
			apiServer.GET("/api/users/me/fee-payments"),
			fetchUserReviews(data.userId),
		]);
		return {
			user: userFromDb,
			reviews,
			payments: feePayments?.payments ?? [],
		};
	});

export const Route = createFileRoute("/{-$locale}/dashboard/user/")({
	loader: ({ context }) => getUserFn({ data: { userId: context.user.id } }),
	pendingComponent: LoadingPage,
	notFoundComponent: NotFoundPage,
	component: UserPage,
});

function UserPage() {
	const t = useExtracted();
	const locale = useLocale();
	const page = Route.useLoaderData();
	const { user } = Route.useRouteContext();

	if (!page) {
		return <ErrorPage title={t("An error occurred")} link="/dashboard" />;
	}

	return (
		<>
			<Alert className="flex flex-col md:flex-row gap-1 justify-between -z-0">
				<div className="flex flex-col">
					<AlertTitle>{t("Your account")}</AlertTitle>
					<AlertDescription>{t("You can see your profile here")}</AlertDescription>
				</div>
				<div className="flex gap-1 flex-col md:flex-row">
					<Button variant="outline" asChild={true}>
						<Link className="flex items-center gap-1" href={"/dashboard/user/settings"}>
							<Pencil size={16} />
							{t("Edit profile")}
						</Link>
					</Button>
					{!page.user.isPrivate && (
						<Button variant="outline" asChild={true}>
							<Link target="_blank" className="flex items-center gap-1" href={`/users/${user.id}`}>
								<Eye size={16} />
								{t("View profile")}
							</Link>
						</Button>
					)}
				</div>
			</Alert>
			<UserOverview user={page.user} reviews={page.reviews} />
			{page.payments.length > 0 && (
				<section className="space-y-2">
					<h3 className="text-lg font-semibold">{t("Membership payments")}</h3>
					<ul className="divide-y rounded-md border">
						{page.payments.map((payment) => (
							<li key={payment.id} className="flex items-center justify-between gap-2 p-3 text-sm">
								<div>
									<div className="font-medium">{payment.club.name}</div>
									<div className="text-muted-foreground">
										{feePeriodLabel(payment.periodStart, payment.periodEnd)}
									</div>
								</div>
								<div className="text-right">
									<div className="font-medium">{payment.amount.toFixed(2)} KM</div>
									<div className="text-muted-foreground">{formatDate(payment.paidAt, locale)}</div>
								</div>
							</li>
						))}
					</ul>
				</section>
			)}
		</>
	);
}
