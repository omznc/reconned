import { apiError, Router, responseSchema } from "@reconned/router";
import { and, count, desc, eq, gte, isNotNull, lt, sql } from "drizzle-orm";
import { createSelectSchema } from "drizzle-zod";
import * as z from "zod";
import {
	club,
	clubFeePayment,
	clubFeePlan,
	clubMembership,
	clubPurchase,
	event,
	eventAttendee,
	user,
} from "../../drizzle/schema";
import { logClubAudit } from "../../lib/audit-logger";
import { requireClubManager } from "../../lib/club-access";
import { db } from "../../lib/db";
import { parseDbTimestamp, sarajevoMidnight } from "../../lib/event-listing";
import { posthog } from "../../lib/posthog";
import { paginationQuerySchema, paginationResponseSchema } from "../../lib/schemas";

const clubsFeesRouter = new Router();

const MAX_AMOUNT = 100000;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type FeePeriodValue = "YEAR" | "HALF_YEAR";

const errorSchema = z.object({ error: z.string() });
const clubFeePlanSchema = createSelectSchema(clubFeePlan);
const clubFeePaymentSchema = createSelectSchema(clubFeePayment);

const periodSchema = z.enum(["YEAR", "HALF_YEAR"]);
const planBodySchema = z.object({
	name: z.string().min(1).max(60),
	period: periodSchema,
	amount: z.number().gt(0).max(MAX_AMOUNT),
});

const paymentBodySchema = z.object({
	feePlanId: z.string().optional(),
	period: periodSchema,
	year: z.number().int().min(2000).max(2100),
	half: z.union([z.literal(1), z.literal(2)]).optional(),
	amount: z.number().min(0).max(MAX_AMOUNT),
	method: z.enum(["cash", "bank"]),
	note: z.string().max(500).optional(),
	paidAt: z.iso.datetime().optional(),
});

const yearQuerySchema = z.coerce.number().int().min(2000).max(2100).optional();

/** Route params are typed as optional. The route pattern always sets them. */
function needed(value: string | undefined): string {
	if (!value) {
		throw apiError.validation("Missing route parameter");
	}
	return value;
}

// ---------- Date helpers ----------

function parseDateOnly(value: string): [number, number, number] {
	const [year = 0, month = 0, day = 0] = value.split("-").map(Number);
	return [year, month, day];
}

/** The instant at 00:00 of the first day of a period. */
function periodStartInstant(periodStart: string): Date {
	const [year, month, day] = parseDateOnly(periodStart);
	return sarajevoMidnight(year, month, day);
}

/** The last millisecond of the last day of a period, in the platform zone. */
function periodEndInstant(periodEnd: string): Date {
	const [year, month, day] = parseDateOnly(periodEnd);
	return new Date(sarajevoMidnight(year, month, day + 1).getTime() - 1);
}

function periodDates(period: FeePeriodValue, year: number, half: 1 | 2 | undefined) {
	if (period === "YEAR") {
		return { periodStart: `${year}-01-01`, periodEnd: `${year}-12-31` };
	}
	return half === 2
		? { periodStart: `${year}-07-01`, periodEnd: `${year}-12-31` }
		: { periodStart: `${year}-01-01`, periodEnd: `${year}-06-30` };
}

// shortcut: year bounds use UTC, not the platform zone, so a payment near midnight on 31 December
// can land in the next year. Use zonedMidnight here if clubs need exact year edges.
function yearBounds(year: number) {
	return { start: `${year}-01-01T00:00:00.000Z`, end: `${year + 1}-01-01T00:00:00.000Z` };
}

function resolveYear(value: number | undefined): number {
	return value ?? new Date().getUTCFullYear();
}

// ---------- Fee plans ----------

async function findPlan(clubId: string, planId: string) {
	const rows = await db
		.select()
		.from(clubFeePlan)
		.where(and(eq(clubFeePlan.id, planId), eq(clubFeePlan.clubId, clubId)))
		.limit(1);
	return rows[0];
}

clubsFeesRouter.get(
	"/clubs/:id/fee-plans",
	async ({ params, response, context }) => {
		await requireClubManager(needed(params.id), context.user.id);

		const plans = await db
			.select()
			.from(clubFeePlan)
			.where(eq(clubFeePlan.clubId, needed(params.id)))
			.orderBy(clubFeePlan.createdAt);

		return response.json({ plans });
	},
	{
		auth: true,
		schema: {
			tags: ["Clubs"],
			summary: "Get club fee plans",
			description: "Get the membership fee plans of a club",
			params: z.object({ id: z.string() }),
			mcpTool: true,
			response: {
				200: z.object({ plans: z.array(clubFeePlanSchema) }),
				...responseSchema([400, 401, 403], errorSchema),
			},
		},
	},
);

clubsFeesRouter.post(
	"/clubs/:id/fee-plans",
	async ({ params, response, context, body }) => {
		await requireClubManager(needed(params.id), context.user.id);

		const now = new Date().toISOString();
		const [plan] = await db
			.insert(clubFeePlan)
			.values({ id: crypto.randomUUID(), clubId: needed(params.id), ...body, createdAt: now, updatedAt: now })
			.returning();

		if (!plan) {
			throw apiError.internal("Failed to create fee plan");
		}

		await logClubAudit({
			clubId: needed(params.id),
			actionType: "FEE_PLAN_CREATE",
			actionData: { id: plan.id, ...body },
			userId: context.user.id,
		});

		return response.json({ success: true, plan });
	},
	{
		auth: true,
		schema: {
			tags: ["Clubs"],
			summary: "Create club fee plan",
			description: "Create a membership fee plan for a club",
			params: z.object({ id: z.string() }),
			body: planBodySchema,
			response: {
				200: z.object({ success: z.boolean(), plan: clubFeePlanSchema }),
				...responseSchema([400, 401, 403, 500], errorSchema),
			},
		},
	},
);

clubsFeesRouter.put(
	"/clubs/:id/fee-plans/:planId",
	async ({ params, response, context, body }) => {
		await requireClubManager(needed(params.id), context.user.id);

		if (!(await findPlan(needed(params.id), needed(params.planId)))) {
			throw apiError.notFound("Fee plan not found");
		}

		const [plan] = await db
			.update(clubFeePlan)
			.set({ ...body, updatedAt: new Date().toISOString() })
			.where(eq(clubFeePlan.id, needed(params.planId)))
			.returning();

		if (!plan) {
			throw apiError.internal("Failed to update fee plan");
		}

		await logClubAudit({
			clubId: needed(params.id),
			actionType: "FEE_PLAN_UPDATE",
			actionData: { id: plan.id, ...body },
			userId: context.user.id,
		});

		return response.json({ success: true, plan });
	},
	{
		auth: true,
		schema: {
			tags: ["Clubs"],
			summary: "Update club fee plan",
			description: "Update a membership fee plan of a club",
			params: z.object({ id: z.string(), planId: z.string() }),
			body: planBodySchema.partial(),
			response: {
				200: z.object({ success: z.boolean(), plan: clubFeePlanSchema }),
				...responseSchema([400, 401, 403, 404, 500], errorSchema),
			},
		},
	},
);

clubsFeesRouter.delete(
	"/clubs/:id/fee-plans/:planId",
	async ({ params, response, context }) => {
		await requireClubManager(needed(params.id), context.user.id);

		const plan = await findPlan(needed(params.id), needed(params.planId));
		if (!plan) {
			throw apiError.notFound("Fee plan not found");
		}

		await db.delete(clubFeePlan).where(eq(clubFeePlan.id, needed(params.planId)));

		await logClubAudit({
			clubId: needed(params.id),
			actionType: "FEE_PLAN_DELETE",
			actionData: { id: plan.id, name: plan.name },
			userId: context.user.id,
		});

		return response.json({ success: true });
	},
	{
		auth: true,
		schema: {
			tags: ["Clubs"],
			summary: "Delete club fee plan",
			description: "Delete a membership fee plan. Payments that used the plan stay.",
			params: z.object({ id: z.string(), planId: z.string() }),
			response: {
				200: z.object({ success: z.boolean() }),
				...responseSchema([400, 401, 403, 404], errorSchema),
			},
		},
	},
);

// ---------- Record and delete a payment ----------

type PaymentBody = z.infer<typeof paymentBodySchema>;
type MembershipRow = typeof clubMembership.$inferSelect;

async function insertPaymentAndExtend(
	tx: Tx,
	input: { clubId: string; membership: MembershipRow; body: PaymentBody; recordedById: string },
) {
	const { clubId, body, recordedById } = input;
	// Lock the row and read it again, so that two payments at the same time cannot lose an end date.
	const [membership = input.membership] = await tx
		.select()
		.from(clubMembership)
		.where(eq(clubMembership.id, input.membership.id))
		.for("update");
	const { periodStart, periodEnd } = periodDates(body.period, body.year, body.half);
	const periodEndAt = periodEndInstant(periodEnd);

	const [payment] = await tx
		.insert(clubFeePayment)
		.values({
			id: crypto.randomUUID(),
			clubId,
			userId: membership.userId,
			feePlanId: body.feePlanId ?? null,
			periodStart,
			periodEnd,
			amount: body.amount,
			method: body.method,
			paidAt: body.paidAt ? new Date(body.paidAt).toISOString() : new Date().toISOString(),
			recordedById,
			note: body.note ?? null,
			previousEndDate: membership.endDate,
		})
		.returning();

	// A null end date means no paid period yet. A payment never shortens a later end date.
	const keepsEndDate = membership.endDate !== null && parseDbTimestamp(membership.endDate) >= periodEndAt;
	const endDate = keepsEndDate ? membership.endDate : periodEndAt.toISOString();
	const startDate = membership.startDate ?? periodStartInstant(periodStart).toISOString();

	await tx
		.update(clubMembership)
		.set({ endDate, startDate, updatedAt: new Date().toISOString() })
		.where(eq(clubMembership.id, membership.id));

	return { payment, endDate, startDate };
}

clubsFeesRouter.post(
	"/clubs/:id/members/:memberId/payments",
	async ({ params, response, context, body }) => {
		const clubId = needed(params.id);
		await requireClubManager(clubId, context.user.id);

		if (body.period === "HALF_YEAR" && !body.half) {
			throw apiError.validation("Half is required for a half-year payment");
		}
		if (body.feePlanId && !(await findPlan(clubId, body.feePlanId))) {
			throw apiError.notFound("Fee plan not found");
		}

		const [row] = await db
			.select({ membership: clubMembership, userName: user.name })
			.from(clubMembership)
			.innerJoin(user, eq(user.id, clubMembership.userId))
			.where(
				and(
					eq(clubMembership.id, needed(params.memberId)),
					eq(clubMembership.clubId, clubId),
					eq(clubMembership.status, "ACTIVE"),
				),
			)
			.limit(1);

		if (!row) {
			throw apiError.notFound("Membership not found");
		}

		const { membership, userName } = row;
		const result = await db.transaction((tx) =>
			insertPaymentAndExtend(tx, { clubId, membership, body, recordedById: context.user.id }),
		);

		if (!result.payment) {
			throw apiError.internal("Failed to record payment");
		}

		await logClubAudit({
			clubId,
			actionType: "MEMBERSHIP_PAYMENT",
			actionData: {
				memberId: membership.id,
				memberName: userName,
				userId: membership.userId,
				amount: body.amount,
				period: body.period,
				year: body.year,
				half: body.half,
				newEndDate: result.endDate,
			},
			userId: context.user.id,
		});

		posthog.capture({
			distinctId: context.user.id,
			event: "club_membership_payment_recorded",
			properties: {
				club_id: clubId,
				member_id: membership.userId,
				amount: body.amount,
				period: body.period,
				year: body.year,
				method: body.method,
				previous_end_date: membership.endDate,
				new_end_date: result.endDate,
			},
		});

		return response.json({
			success: true,
			payment: result.payment,
			membership: { id: membership.id, startDate: result.startDate, endDate: result.endDate },
		});
	},
	{
		auth: true,
		bustCache: ["clubs", "club:{id}", "users", "public:feed"],
		schema: {
			tags: ["Clubs"],
			summary: "Record membership payment",
			description: "Record a fee payment for a member and extend the membership to the end of the paid period",
			params: z.object({ id: z.string(), memberId: z.string() }),
			body: paymentBodySchema,
			mcpTool: true,
			response: {
				200: z.object({
					success: z.boolean(),
					payment: clubFeePaymentSchema,
					membership: z.object({
						id: z.string(),
						startDate: z.string().nullable(),
						endDate: z.string().nullable(),
					}),
				}),
				...responseSchema([400, 401, 403, 404, 500], errorSchema),
			},
		},
	},
);

/**
 * Close the gap in the chain of payments. A later payment can store the period end of the deleted
 * payment as its previous end date. Give it the previous end date of the deleted payment instead.
 */
async function spliceChain(tx: Tx, payment: typeof clubFeePayment.$inferSelect) {
	if (!payment.userId) {
		return;
	}

	const paymentEnd = periodEndInstant(payment.periodEnd).getTime();
	const others = await tx
		.select({ id: clubFeePayment.id, previousEndDate: clubFeePayment.previousEndDate })
		.from(clubFeePayment)
		.where(and(eq(clubFeePayment.clubId, payment.clubId), eq(clubFeePayment.userId, payment.userId)));

	for (const other of others) {
		const isLinked =
			other.id !== payment.id &&
			other.previousEndDate !== null &&
			parseDbTimestamp(other.previousEndDate).getTime() === paymentEnd;
		if (isLinked) {
			await tx
				.update(clubFeePayment)
				.set({ previousEndDate: payment.previousEndDate })
				.where(eq(clubFeePayment.id, other.id));
		}
	}
}

/** Lock the membership row of a user in a club until the transaction ends. */
async function lockMembership(tx: Tx, clubId: string, userId: string) {
	const [membership] = await tx
		.select()
		.from(clubMembership)
		.where(and(eq(clubMembership.clubId, clubId), eq(clubMembership.userId, userId)))
		.limit(1)
		.for("update");
	return membership;
}

/**
 * Put the membership end date back after a payment is deleted. Skip it if somebody changed the
 * end date after the payment, because then the payment no longer owns that date.
 */
async function restoreEndDate(
	tx: Tx,
	payment: typeof clubFeePayment.$inferSelect,
	membership: MembershipRow | undefined,
) {
	if (!payment.userId || !membership?.endDate) {
		return null;
	}

	const paymentEnd = periodEndInstant(payment.periodEnd).getTime();
	if (parseDbTimestamp(membership.endDate).getTime() !== paymentEnd) {
		return null;
	}

	const [latest] = await tx
		.select({ periodEnd: sql<string | null>`max(${clubFeePayment.periodEnd})::text` })
		.from(clubFeePayment)
		.where(and(eq(clubFeePayment.clubId, payment.clubId), eq(clubFeePayment.userId, payment.userId)));

	const candidates = [
		payment.previousEndDate ? parseDbTimestamp(payment.previousEndDate).getTime() : null,
		latest?.periodEnd ? periodEndInstant(latest.periodEnd).getTime() : null,
	].filter((value): value is number => value !== null);

	// No earlier end date and no other payment: the member had no paid period before this payment.
	const endDate = candidates.length === 0 ? null : new Date(Math.max(...candidates)).toISOString();
	await tx
		.update(clubMembership)
		.set({ endDate, updatedAt: new Date().toISOString() })
		.where(eq(clubMembership.id, membership.id));
	return endDate;
}

clubsFeesRouter.delete(
	"/clubs/:id/fee-payments/:paymentId",
	async ({ params, response, context }) => {
		const clubId = needed(params.id);
		await requireClubManager(clubId, context.user.id);

		const restoredEndDate = await db.transaction(async (tx) => {
			const paymentId = needed(params.paymentId);
			const loadPayment = async () => {
				const [row] = await tx
					.select()
					.from(clubFeePayment)
					.where(and(eq(clubFeePayment.id, paymentId), eq(clubFeePayment.clubId, clubId)))
					.limit(1);
				if (!row) {
					throw apiError.notFound("Payment not found");
				}
				return row;
			};

			// Lock the membership first. Two deletes for one member then run one after the other.
			const { userId } = await loadPayment();
			const membership = userId ? await lockMembership(tx, clubId, userId) : undefined;
			const payment = await loadPayment();

			await spliceChain(tx, payment);
			await tx.delete(clubFeePayment).where(eq(clubFeePayment.id, payment.id));
			return { payment, endDate: await restoreEndDate(tx, payment, membership) };
		});

		await logClubAudit({
			clubId,
			actionType: "MEMBERSHIP_PAYMENT_DELETE",
			actionData: {
				id: restoredEndDate.payment.id,
				userId: restoredEndDate.payment.userId,
				amount: restoredEndDate.payment.amount,
				periodStart: restoredEndDate.payment.periodStart,
				periodEnd: restoredEndDate.payment.periodEnd,
				restoredEndDate: restoredEndDate.endDate,
			},
			userId: context.user.id,
		});

		return response.json({ success: true });
	},
	{
		auth: true,
		bustCache: ["clubs", "club:{id}", "users", "public:feed"],
		schema: {
			tags: ["Clubs"],
			summary: "Delete membership payment",
			description: "Delete a fee payment and restore the membership end date that it changed",
			params: z.object({ id: z.string(), paymentId: z.string() }),
			response: {
				200: z.object({ success: z.boolean() }),
				...responseSchema([400, 401, 403, 404], errorSchema),
			},
		},
	},
);

// ---------- Payment lists ----------

const paymentUserSchema = z.object({
	id: z.string(),
	name: z.string(),
	callsign: z.string().nullable(),
	image: z.string().nullable(),
});

clubsFeesRouter.get(
	"/clubs/:id/fee-payments",
	async ({ params, response, context, query }) => {
		const clubId = needed(params.id);
		await requireClubManager(clubId, context.user.id);

		const { page, perPage } = query;
		const bounds = yearBounds(resolveYear(query.year));
		const where = and(
			eq(clubFeePayment.clubId, clubId),
			gte(clubFeePayment.paidAt, bounds.start),
			lt(clubFeePayment.paidAt, bounds.end),
		);

		const payments = await db
			.select({
				payment: clubFeePayment,
				user: { id: user.id, name: user.name, callsign: user.callsign, image: user.image },
				planName: clubFeePlan.name,
			})
			.from(clubFeePayment)
			.leftJoin(user, eq(user.id, clubFeePayment.userId))
			.leftJoin(clubFeePlan, eq(clubFeePlan.id, clubFeePayment.feePlanId))
			.where(where)
			.orderBy(desc(clubFeePayment.paidAt))
			.limit(perPage)
			.offset((page - 1) * perPage);

		const [totalRow] = await db.select({ count: count() }).from(clubFeePayment).where(where);
		const total = totalRow?.count ?? 0;

		return response.json({
			payments: payments.map((row) => ({ ...row.payment, user: row.user, planName: row.planName })),
			pagination: { page, perPage, total, totalPages: Math.ceil(total / perPage) },
		});
	},
	{
		auth: true,
		schema: {
			tags: ["Clubs"],
			summary: "Get club fee payments",
			description: "Get the fee payments of a club for one calendar year, newest first",
			params: z.object({ id: z.string() }),
			query: paginationQuerySchema.extend({ year: yearQuerySchema }),
			mcpTool: true,
			response: {
				200: z.object({
					payments: z.array(
						clubFeePaymentSchema.extend({
							user: paymentUserSchema.nullable(),
							planName: z.string().nullable(),
						}),
					),
					pagination: paginationResponseSchema,
				}),
				...responseSchema([400, 401, 403], errorSchema),
			},
		},
	},
);

clubsFeesRouter.get(
	"/users/me/fee-payments",
	async ({ response, context }) => {
		// shortcut: no pagination, the newest 200 payments only. Add paging if one user pays in many clubs.
		const rows = await db
			.select({
				payment: clubFeePayment,
				club: { id: club.id, name: club.name, slug: club.slug, logo: club.logo },
				planName: clubFeePlan.name,
			})
			.from(clubFeePayment)
			.innerJoin(club, eq(club.id, clubFeePayment.clubId))
			.leftJoin(clubFeePlan, eq(clubFeePlan.id, clubFeePayment.feePlanId))
			.where(eq(clubFeePayment.userId, context.user.id))
			.orderBy(desc(clubFeePayment.paidAt))
			.limit(200);

		return response.json({
			payments: rows.map((row) => ({ ...row.payment, club: row.club, planName: row.planName })),
		});
	},
	{
		auth: true,
		schema: {
			tags: ["Users"],
			summary: "Get my fee payments",
			description: "Get the membership fee payments of the signed-in user across all clubs",
			response: {
				200: z.object({
					payments: z.array(
						clubFeePaymentSchema.extend({
							club: z.object({
								id: z.string(),
								name: z.string(),
								slug: z.string().nullable(),
								logo: z.string().nullable(),
							}),
							planName: z.string().nullable(),
						}),
					),
				}),
				...responseSchema([401], errorSchema),
			},
		},
	},
);

// ---------- Treasury ----------

const monthOf = (column: unknown) => sql<number>`extract(month from ${column})::int`;
const yearOf = (column: unknown) => sql<number>`extract(year from ${column})::int`;
const sumOf = (column: unknown) => sql<number>`coalesce(sum(${column}), 0)::float8`;

/** Spread month rows onto a map of month number to total. */
function toMonthMap(rows: { month: number; total: number }[]) {
	return new Map(rows.map((row) => [row.month, row.total]));
}

async function yearsWithActivity(clubId: string) {
	const [fees, events, expenses] = await Promise.all([
		db
			.selectDistinct({ year: yearOf(clubFeePayment.paidAt) })
			.from(clubFeePayment)
			.where(eq(clubFeePayment.clubId, clubId)),
		db
			.selectDistinct({ year: yearOf(eventAttendee.paidAt) })
			.from(eventAttendee)
			.innerJoin(event, eq(event.id, eventAttendee.eventId))
			.where(and(eq(event.clubId, clubId), isNotNull(eventAttendee.paidAt))),
		db
			.selectDistinct({ year: yearOf(clubPurchase.createdAt) })
			.from(clubPurchase)
			.where(eq(clubPurchase.clubId, clubId)),
	]);

	const years = new Set([new Date().getUTCFullYear(), ...[...fees, ...events, ...expenses].map((row) => row.year)]);
	return [...years].sort((a, b) => b - a);
}

async function treasuryMonthMaps(clubId: string, year: number) {
	const bounds = yearBounds(year);
	const feeMonth = monthOf(clubFeePayment.paidAt);
	const eventMonth = monthOf(eventAttendee.paidAt);
	const expenseMonth = monthOf(clubPurchase.createdAt);

	const [fees, events, expenses] = await Promise.all([
		db
			.select({ month: feeMonth, total: sumOf(clubFeePayment.amount) })
			.from(clubFeePayment)
			.where(
				and(
					eq(clubFeePayment.clubId, clubId),
					gte(clubFeePayment.paidAt, bounds.start),
					lt(clubFeePayment.paidAt, bounds.end),
				),
			)
			.groupBy(feeMonth),
		// shortcut: event income uses the current costPerPerson, so a later price change rewrites past income; store the paid amount on the attendee if clubs need exact history.
		db
			.select({ month: eventMonth, total: sumOf(event.costPerPerson) })
			.from(eventAttendee)
			.innerJoin(event, eq(event.id, eventAttendee.eventId))
			.where(
				and(
					eq(event.clubId, clubId),
					isNotNull(eventAttendee.paidAt),
					gte(eventAttendee.paidAt, bounds.start),
					lt(eventAttendee.paidAt, bounds.end),
				),
			)
			.groupBy(eventMonth),
		db
			.select({ month: expenseMonth, total: sumOf(clubPurchase.amount) })
			.from(clubPurchase)
			.where(
				and(
					eq(clubPurchase.clubId, clubId),
					gte(clubPurchase.createdAt, bounds.start),
					lt(clubPurchase.createdAt, bounds.end),
				),
			)
			.groupBy(expenseMonth),
	]);

	return { fees: toMonthMap(fees), events: toMonthMap(events), expenses: toMonthMap(expenses) };
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

clubsFeesRouter.get(
	"/clubs/:id/treasury",
	async ({ params, response, context, query }) => {
		const clubId = needed(params.id);
		await requireClubManager(clubId, context.user.id);

		const year = resolveYear(query.year);
		const [maps, years] = await Promise.all([treasuryMonthMaps(clubId, year), yearsWithActivity(clubId)]);

		const months = Array.from({ length: 12 }, (_, index) => ({
			month: index + 1,
			fees: maps.fees.get(index + 1) ?? 0,
			events: maps.events.get(index + 1) ?? 0,
			expenses: maps.expenses.get(index + 1) ?? 0,
		}));

		const fees = sum(months.map((row) => row.fees));
		const events = sum(months.map((row) => row.events));
		const expenses = sum(months.map((row) => row.expenses));

		return response.json({
			year,
			years,
			totals: { fees, events, expenses, balance: fees + events - expenses },
			months,
		});
	},
	{
		auth: true,
		schema: {
			tags: ["Clubs"],
			summary: "Get club treasury",
			description: "Get yearly income and expense totals for a club, with a monthly breakdown",
			params: z.object({ id: z.string() }),
			query: z.object({ year: yearQuerySchema }),
			mcpTool: true,
			response: {
				200: z.object({
					year: z.number(),
					years: z.array(z.number()),
					totals: z.object({
						fees: z.number(),
						events: z.number(),
						expenses: z.number(),
						balance: z.number(),
					}),
					months: z.array(
						z.object({
							month: z.number(),
							fees: z.number(),
							events: z.number(),
							expenses: z.number(),
						}),
					),
				}),
				...responseSchema([400, 401, 403], errorSchema),
			},
		},
	},
);

export { clubsFeesRouter };
