"use client";

import { Archive, ArchiveRestore, Calendar, LogOut, UserCircle, UserMinus, Wallet } from "lucide-react";
import { useExtracted, useLocale } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { GenericDataTable } from "@/components/generic-data-table";
import { LeaveClubButton } from "@/components/leave-club-button";
import { formatDate } from "@/components/redesign/format-event-date";
import { useConfirm } from "@/components/ui/alert-dialog-provider";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Link, useRouter } from "@/i18n/navigation";
import apiClient from "@/lib/api/api.client";
import type { ApiResponse } from "@/lib/api/api-type-helpers";
import { MemberArchiveForm } from "@/routes/{-$locale}/dashboard/$clubId/members/-components/member-archive.form";
import { MembershipExtensionForm } from "@/routes/{-$locale}/dashboard/$clubId/members/-components/membership-extension.form";
import { MembershipPaymentForm } from "@/routes/{-$locale}/dashboard/$clubId/members/-components/membership-payment.form";

type ClubMember = ApiResponse<"/api/clubs/{id}/members", "get">["members"][number];

interface MembersTableProps {
	members: ClubMember[];
	totalMembers: number;
	pageSize: number;
	currentUserId?: string;
	currentUserRole?: "CLUB_OWNER" | "MANAGER" | "USER";
}

export function MembersTable(props: MembersTableProps) {
	const confirm = useConfirm();
	const t = useExtracted();
	const locale = useLocale();
	const router = useRouter();

	const [membershipToExtend, setMembershipToExtend] = useState<ClubMember | null>(null);
	const [membershipToPay, setMembershipToPay] = useState<ClubMember | null>(null);
	const isManagerRole = props.currentUserRole === "CLUB_OWNER" || props.currentUserRole === "MANAGER";
	const [membershipToArchive, setMembershipToArchive] = useState<{
		id: string;
		clubId: string;
		userName: string;
	} | null>(null);

	const handleUnarchive = async (member: ClubMember, clubId: string) => {
		const confirmed = await confirm({
			title: t("Bring {name} back?", { name: member.userName }),
			body: t("Their membership becomes active again, with the Member role."),
			cancelButton: t("Cancel"),
			actionButton: t("Confirm"),
		});

		if (!confirmed) {
			return;
		}

		try {
			const { error } = await apiClient.POST("/api/clubs/{id}/members/{memberId}/unarchive", {
				params: {
					path: {
						id: clubId,
						memberId: member.id,
					},
				},
			});

			if (error) {
				toast.error(error.error || t("An error occurred while restoring the member"));
				return;
			}

			toast.success(t("Member successfully restored"));
			router.refresh();
		} catch {
			toast.error(t("An error occurred while restoring the member"));
		}
	};

	const handleRemove = async (member: ClubMember, clubId: string) => {
		if (member.role === "CLUB_OWNER") {
			return;
		}

		const confirmed = await confirm({
			title: t("Are you sure?"),
			body: t("Are you sure you want to remove {name} from the club?", { name: member.userName }),
			cancelButton: t("Cancel"),
			actionButton: t("Confirm"),
			actionButtonVariant: "destructive",
		});

		if (!confirmed) {
			return;
		}

		try {
			const { error } = await apiClient.DELETE("/api/clubs/{id}/members/{memberId}", {
				params: {
					path: {
						id: clubId,
						memberId: member.id,
					},
				},
			});

			if (error) {
				toast.error(error.error || t("An error occurred while removing the member"));
				return;
			}

			toast.success(t("Member successfully removed"));
			router.refresh();
		} catch {
			toast.error(t("An error occurred while removing the member"));
		}
	};

	const getMembershipStatus = (membership: ClubMember) => {
		const today = new Date();

		if (membership.status === "ARCHIVED") {
			return membership.archiveReason === "DECEASED"
				? ({ label: t("In memoriam"), variant: "secondary" } as const)
				: ({ label: t("Archived"), variant: "outline" } as const);
		}

		if (!membership.startDate && !membership.endDate) {
			return {
				label: t("No end date"),
				variant: "default",
			} as const;
		}

		if (membership.endDate && new Date(membership.endDate) < today) {
			return {
				label: t("Expired"),
				variant: "outline",
			} as const;
		}

		if (membership.endDate) {
			// Check if membership expires within 7 days
			const sevenDaysFromNow = new Date();
			sevenDaysFromNow.setDate(today.getDate() + 7);

			if (new Date(membership.endDate) < sevenDaysFromNow) {
				return {
					label: t("Expiring soon"),
					variant: "secondary",
				} as const;
			}

			return {
				label: t("Active"),
				variant: "default",
			} as const;
		}

		return {
			label: t("Active"),
			variant: "default",
		} as const;
	};

	return (
		<>
			<GenericDataTable
				data={props.members}
				totalPages={Math.ceil(props.totalMembers / props.pageSize)}
				searchPlaceholder={t("Search members...")}
				columns={[
					{
						key: "avatar",
						header: "Avatar",
						cellConfig: {
							variant: "custom",
							component: (_, row) => (
								<Avatar className="h-8 w-8">
									<AvatarImage src={row?.userAvatar || undefined} alt="Avatar" />
									<AvatarFallback name={row.userName} />
								</Avatar>
							),
						},
					},
					{
						key: "userName",
						header: t("Name"),
						sortable: true,
					},
					{
						key: "userCallsign",
						header: t("Callsign"),
						sortable: true,
					},
					{
						key: "role",
						header: t("Role"),
						sortable: true,
						cellConfig: {
							variant: "badge",
							valueMap: {
								CLUB_OWNER: t("Owner"),
								MANAGER: t("Manager"),
								USER: t("Member"),
							},
							badgeVariants: {
								CLUB_OWNER: "bg-red-100 text-red-800",
								MANAGER: "bg-blue-100 text-blue-800",
								MEMBER: "bg-gray-100 text-gray-800",
							},
						},
					},
					{
						key: "membershipStatus",
						header: t("Status"),
						sortable: false,
						cellConfig: {
							variant: "custom",
							component: (_, row) => {
								const status = getMembershipStatus(row);
								return (
									<Badge className="px-2 py-1 text-xs" variant={status.variant}>
										{status.label}
									</Badge>
								);
							},
						},
					},
					{
						key: "startDate",
						header: t("Join date"),
						sortable: true,
						cellConfig: {
							variant: "custom",
							component: (_, row) => (
								<span>{row.startDate ? formatDate(row.startDate, locale) : t("Not set")}</span>
							),
						},
					},
					{
						key: "endDate",
						header: t("Expiry date"),
						sortable: true,
						cellConfig: {
							variant: "custom",
							component: (_, row) => (
								<span>{row.endDate ? formatDate(row.endDate, locale) : t("No end date")}</span>
							),
						},
					},
					{
						key: "actions",
						header: t("Actions"),
						cellConfig: {
							variant: "custom",
							components: (row) => {
								const isSelf = props.currentUserId === row.userId;
								const isClubOwner = row.role === "CLUB_OWNER";
								const isArchived = row.status === "ARCHIVED";
								const isManager =
									props.currentUserRole === "CLUB_OWNER" || props.currentUserRole === "MANAGER";

								const items = [];

								// View profile action - for everyone
								items.push(
									<DropdownMenuItem key="profile" asChild>
										<Link href={`/users/${row.userSlug || row.userId}`} target="_blank">
											<UserCircle className="size-4" />
											{t("Profile")}
										</Link>
									</DropdownMenuItem>,
								);

								// Leave club action - only for current user who isn't owner
								if (isSelf && !isClubOwner && !isArchived) {
									items.push(
										<DropdownMenuItem key="leave">
											<LeaveClubButton
												clubId={row.clubId}
												isClubOwner={false}
												renderAsMenuItem
												icon={<LogOut className="size-4 mr-2" />}
											/>
										</DropdownMenuItem>,
									);
								}

								// Archive keeps the person in the club's history; removing erases them from it.
								if (isManager && !isClubOwner && !isSelf && !isArchived) {
									items.push(
										<DropdownMenuItem
											key="archive"
											onClick={() =>
												setMembershipToArchive({
													id: row.id,
													clubId: row.clubId,
													userName: row.userName,
												})
											}
										>
											<Archive className="size-4" />
											{t("Archive")}
										</DropdownMenuItem>,
									);
								}

								if (isManager && isArchived) {
									items.push(
										<DropdownMenuItem
											key="unarchive"
											onClick={() => handleUnarchive(row, row.clubId)}
										>
											<ArchiveRestore className="size-4" />
											{t("Restore")}
										</DropdownMenuItem>,
									);
								}

								// Remove member action - can't remove yourself or the owner
								if (!isClubOwner && !isSelf) {
									items.push(
										<DropdownMenuItem
											key="remove"
											className="text-destructive focus:text-destructive"
											onClick={() => handleRemove(row, row.clubId)}
										>
											<UserMinus className="size-4" />
											{t("Remove")}
										</DropdownMenuItem>,
									);
								}

								// Extend membership - only managers and owners
								if (isManager && !isArchived) {
									items.push(
										<DropdownMenuItem
											key="extend"
											onClick={() => {
												setMembershipToExtend(row);
											}}
										>
											<Calendar className="size-4" />
											{t("Extend")}
										</DropdownMenuItem>,
										<DropdownMenuItem key="pay" onClick={() => setMembershipToPay(row)}>
											<Wallet className="size-4" />
											{t("Record payment")}
										</DropdownMenuItem>,
									);
								}

								return items;
							},
						},
					},
				]}
				filters={[
					{
						key: "role",
						label: "Filter po ulozi",
						options: [
							{ label: t("All roles"), value: "all" },
							{ label: t("Owner"), value: "CLUB_OWNER" },
							{ label: t("Manager"), value: "MANAGER" },
							{ label: t("Member"), value: "USER" },
						],
					},
					{
						key: "status",
						label: t("Filter by status"),
						// Matches the server's own default, so the control shows what is on screen.
						defaultValue: "ACTIVE",
						options: [
							{ label: t("Active"), value: "ACTIVE" },
							{ label: t("Archived"), value: "ARCHIVED" },
							{ label: t("All"), value: "ALL" },
						],
					},
					...(isManagerRole
						? [
								{
									key: "unpaid",
									label: t("Filter by payment"),
									options: [
										{ label: t("All members"), value: "all" },
										{ label: t("Unpaid only"), value: "yes" },
									],
								},
							]
						: []),
				]}
			/>

			{membershipToArchive && (
				<MemberArchiveForm
					clubId={membershipToArchive.clubId}
					member={membershipToArchive}
					open={Boolean(membershipToArchive)}
					onOpenChange={(isOpen) => {
						if (!isOpen) {
							setMembershipToArchive(null);
						}
					}}
				/>
			)}

			{membershipToPay && (
				<MembershipPaymentForm
					clubId={membershipToPay.clubId}
					membership={{
						id: membershipToPay.id,
						userName: membershipToPay.userName,
						endDate: membershipToPay.endDate,
					}}
					open={true}
					onOpenChange={(isOpen) => {
						if (!isOpen) {
							setMembershipToPay(null);
						}
					}}
				/>
			)}

			{membershipToExtend && (
				<MembershipExtensionForm
					clubId={membershipToExtend.clubId}
					membership={{
						...membershipToExtend,
						user: {
							name: membershipToExtend.userName,
							image: membershipToExtend.userAvatar,
						},
					}}
					variant="button"
					open={!!membershipToExtend}
					onOpenChange={(isOpen) => {
						if (!isOpen) {
							setMembershipToExtend(null);
						}
					}}
				/>
			)}
		</>
	);
}
