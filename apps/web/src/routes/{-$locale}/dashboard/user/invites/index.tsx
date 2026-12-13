import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { ArrowUpRight, Calendar, Globe, MapPin, Users } from "lucide-react";
import { useExtracted, useLocale } from "next-intl";
import { ErrorPage } from "@/components/error-page";
import { NotFoundPage } from "@/components/not-found-page";
import { formatDate } from "@/components/redesign/format-event-date";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Link } from "@/i18n/navigation";
import apiServer from "@/lib/api/api";
import { withUtmSource } from "@/lib/utm";
import { InviteActions } from "@/routes/{-$locale}/dashboard/user/invites/-components/invite-actions";
import { TeamInviteActions } from "@/routes/{-$locale}/dashboard/user/invites/-components/team-invite-actions";

const getInvitesFn = createServerFn({ method: "GET" }).handler(async () => {
	const [{ data, error }, { data: teamInviteData }] = await Promise.all([
		apiServer.GET("/api/users/invites"),
		apiServer.GET("/api/events/team-invites"),
	]);

	if (error || !data) {
		return null;
	}

	// A failed team-invite fetch should not take the club invites down with it.
	return { invites: data.invites, teamInvites: teamInviteData?.invites ?? [] };
});

export const Route = createFileRoute("/{-$locale}/dashboard/user/invites/")({
	loader: () => getInvitesFn(),
	notFoundComponent: NotFoundPage,
	component: InvitesPage,
});

function InvitesPage() {
	const t = useExtracted();
	const locale = useLocale();
	const result = Route.useLoaderData();

	if (!result) {
		return <ErrorPage title={t("Error loading invitations")} />;
	}

	const { invites, teamInvites } = result;

	return (
		<div className="container py-6 space-y-6">
			{teamInvites.length > 0 && (
				<div className="space-y-4">
					<h1 className="text-2xl font-bold">{t("Event team invitations")}</h1>
					<p className="text-muted-foreground text-sm">
						{t("Someone added you to their team. You only count towards the event once you accept.")}
					</p>
					<div className="grid gap-4">
						{teamInvites.map((invite) => (
							<Card key={invite.registrationId}>
								<CardHeader>
									<div className="flex items-start justify-between gap-4">
										<div className="flex-1">
											<div className="flex items-center gap-2">
												<h3 className="text-lg font-semibold">{invite.eventName}</h3>
												{invite.status === "WAITLISTED" && (
													<Badge variant="secondary">{t("Waiting list")}</Badge>
												)}
												<Link
													href={`/events/${invite.eventSlug || invite.eventId}`}
													target="_blank"
													rel="noopener noreferrer"
													className="text-muted-foreground hover:text-foreground transition-colors"
													title={t("View public page")}
												>
													<ArrowUpRight className="h-4 w-4" />
												</Link>
											</div>
											<p className="text-sm text-muted-foreground mt-1">
												{invite.status === "WAITLISTED"
													? t(
															"This event was full when you accepted. You take the next place that frees up.",
														)
													: t("Invited by {name}", { name: invite.invitedByName })}
											</p>
										</div>
										<TeamInviteActions
											eventId={invite.eventId}
											registrationId={invite.registrationId}
											isWaitlisted={invite.status === "WAITLISTED"}
										/>
									</div>
								</CardHeader>
								<CardContent>
									<div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
										<div className="flex items-center gap-2">
											<Calendar className="h-4 w-4 text-muted-foreground" />
											<span>
												{formatDate(invite.eventDateStart, locale, {
													dateStyle: "short",
													timeStyle: "short",
													hourCycle: "h23",
												})}
											</span>
										</div>
										{invite.eventLocation && (
											<div className="flex items-center gap-2">
												<MapPin className="h-4 w-4 text-muted-foreground" />
												<span>{invite.eventLocation}</span>
											</div>
										)}
									</div>
								</CardContent>
							</Card>
						))}
					</div>
				</div>
			)}

			<h1 className="text-2xl font-bold">{t("Invitations")}</h1>

			{invites.length === 0 ? (
				<p className="text-muted-foreground">{t("You have no invitations")}</p>
			) : (
				<div className="grid gap-4">
					{invites.map((invite) => (
						<Card key={invite.id}>
							<CardHeader>
								<div className="flex items-start justify-between">
									<div className="flex-1">
										<div className="flex items-center gap-2">
											<h3 className="text-lg font-semibold">{invite.club.name}</h3>
											{!invite.club.isPrivate && (
												<Link
													href={`/clubs/${invite.club.slug || invite.club.id}`}
													target="_blank"
													rel="noopener noreferrer"
													className="text-muted-foreground hover:text-foreground transition-colors"
													title={t("View public page")}
												>
													<ArrowUpRight className="h-4 w-4" />
												</Link>
											)}
										</div>
										<div className="flex flex-wrap gap-2 mt-2">
											{invite.club.verified && (
												<Badge variant="secondary" className="text-xs">
													{t("Verified")}
												</Badge>
											)}
											{invite.club.isAllied && (
												<Badge variant="outline" className="text-xs">
													{t("Allied")}
												</Badge>
											)}
											{invite.club.isPrivate && (
												<Badge variant="destructive" className="text-xs">
													{t("Private")}
												</Badge>
											)}
										</div>
									</div>
									<InviteActions invite={invite} />
								</div>
							</CardHeader>
							<CardContent className="space-y-3">
								{invite.club.description && (
									<p className="text-sm text-muted-foreground">{invite.club.description}</p>
								)}
								<div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
									{invite.club.location && (
										<div className="flex items-center gap-2">
											<MapPin className="h-4 w-4 text-muted-foreground" />
											<span>{invite.club.location}</span>
										</div>
									)}
									{invite.club.website && (
										<div className="flex items-center gap-2">
											<Globe className="h-4 w-4 text-muted-foreground" />
											<a
												href={withUtmSource(invite.club.website)}
												target="_blank"
												rel="noopener noreferrer"
												className="text-blue-600 hover:underline"
											>
												{t("Website")}
											</a>
										</div>
									)}
									{invite.club.dateFounded && (
										<div className="flex items-center gap-2">
											<Calendar className="h-4 w-4 text-muted-foreground" />
											<span>
												{t("Founded")}{" "}
												{formatDate(invite.club.dateFounded, locale, { year: "numeric" })}
											</span>
										</div>
									)}
									<div className="flex items-center gap-2">
										<Users className="h-4 w-4 text-muted-foreground" />
										<span>
											{invite.club._count?.members || 0} {t("members")}
										</span>
									</div>
									{invite.club.contactEmail && (
										<div className="flex items-center gap-2">
											<span className="text-muted-foreground">📧</span>
											<a
												href={`mailto:${invite.club.contactEmail}`}
												className="text-blue-600 hover:underline"
											>
												{t("Contact")}
											</a>
										</div>
									)}
								</div>
							</CardContent>
						</Card>
					))}
				</div>
			)}
		</div>
	);
}
