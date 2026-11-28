"use client";

import { useExtracted, useLocale } from "next-intl";
import { formatDate } from "@/components/redesign/format-event-date";
import { Badge } from "@/components/ui/badge";
import {
	Credenza,
	CredenzaBody,
	CredenzaContent,
	CredenzaDescription,
	CredenzaHeader,
	CredenzaTitle,
} from "@/components/ui/credenza";
import type { ApiResponse } from "@/lib/api/api-type-helpers";
import { UserActions } from "@/routes/{-$locale}/dashboard/admin/users/-components/user-table-actions";

type AdminUser = ApiResponse<"/api/admin/users", "get">["users"][number];

type Props = {
	user?: AdminUser;
	onClose?: () => void;
};

export function UserSheet({ user, onClose }: Props) {
	const t = useExtracted();
	const locale = useLocale();
	return (
		<Credenza open={Boolean(user)} onOpenChange={() => onClose?.()}>
			<CredenzaContent>
				<CredenzaHeader>
					<CredenzaTitle>{user?.name || t("Does not exist")}</CredenzaTitle>
					<CredenzaDescription className="ph-mask">
						{user?.email || t("User does not exist")}
					</CredenzaDescription>
				</CredenzaHeader>
				<CredenzaBody>
					{!user && <p>{t("User not found.")}</p>}
					{user && (
						<div className="space-y-4">
							<div className="space-y-2">
								<h4 className="font-medium">{t("Information")}</h4>
								<div className="grid gap-2 text-sm">
									{user.callsign && (
										<div>
											<span className="text-muted-foreground">{t("Callsign:")}</span>{" "}
											{user.callsign}
										</div>
									)}
									<div>
										<span className="text-muted-foreground">{t("Member since:")}</span>{" "}
										{formatDate(user.createdAt, locale)}
									</div>
									{user.banned && (
										<span className="text-red-600">
											{t("Banned until")}{" "}
											{user.banExpires ? formatDate(user.banExpires, locale) : t("N/A")}
										</span>
									)}
								</div>
							</div>

							{user.clubMembership.length > 0 && (
								<div className="space-y-2">
									<h4 className="font-medium">{t("Clubs")}</h4>
									<div className="flex gap-1">
										{user.clubMembership.map((m) => (
											<Badge variant="outline" key={m.id}>
												{m.club?.name || m.clubId}
											</Badge>
										))}
									</div>
								</div>
							)}

							<UserActions user={user} />
						</div>
					)}
				</CredenzaBody>
			</CredenzaContent>
		</Credenza>
	);
}
