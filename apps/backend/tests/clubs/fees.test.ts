import { describe, expect, test } from "bun:test";
import { createUser, type TestUser, testDb } from "../helpers/auth";
import { api } from "../helpers/client";
import { createEvent, register } from "../helpers/people";

async function createClub(owner: TestUser) {
	const countries = await api(owner.cookie).get("/api/countries");
	const response = await api(owner.cookie).post("/api/clubs", {
		name: `Fee Club ${crypto.randomUUID().slice(0, 8)}`,
		countryId: countries.body[0]?.id,
		location: "Sarajevo",
	});
	expect(response.status).toBe(200);
	return response.body.club as { id: string };
}

/** Adds `user` as a plain member. `endDate` is an ISO string or null for a member with no end date. */
async function addMember(clubId: string, user: TestUser, endDate: string | null = null) {
	const id = crypto.randomUUID();
	await testDb.unsafe(
		`INSERT INTO "ClubMembership" (id, "userId", "clubId", role, "startDate", "endDate", "createdAt", "updatedAt")
		 VALUES ('${id}', '${user.id}', '${clubId}', 'USER', now(), ${endDate ? `'${endDate}'` : "NULL"}, now(), now())`,
	);
	return id;
}

async function setup(endDate: string | null = null) {
	const owner = await createUser();
	const member = await createUser();
	const club = await createClub(owner);
	const memberId = await addMember(club.id, member, endDate);
	return { owner, member, club, memberId };
}

const pay = (owner: TestUser, clubId: string, memberId: string, body: Record<string, unknown> = {}) =>
	api(owner.cookie).post(`/api/clubs/${clubId}/members/${memberId}/payments`, {
		period: "YEAR",
		year: 2031,
		amount: 50,
		method: "cash",
		...body,
	});

async function dbEndDate(memberId: string) {
	const rows = await testDb.unsafe(`SELECT "endDate" FROM "ClubMembership" WHERE id = '${memberId}'`);
	const value = rows[0]?.endDate as Date | null;
	return value ? value.toISOString() : null;
}

const sarajevoDay = (iso: string) =>
	new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Sarajevo" }).format(new Date(iso));

describe("membership fees", () => {
	describe("POST /clubs/:id/members/:memberId/payments", () => {
		test("a year payment ends the membership on the last day of the year", async () => {
			const { owner, club, memberId } = await setup("2029-03-01T00:00:00.000Z");

			const response = await pay(owner, club.id, memberId);
			expect(response.status).toBe(200);
			expect(sarajevoDay(response.body.membership.endDate)).toBe("2031-12-31");
			expect(response.body.payment.periodStart).toBe("2031-01-01");
			expect(response.body.payment.periodEnd).toBe("2031-12-31");
			// The last millisecond: one more millisecond is the next day in the platform zone.
			expect(sarajevoDay(new Date(Date.parse(response.body.membership.endDate) + 1).toISOString())).toBe(
				"2032-01-01",
			);
		});

		test("a first half payment ends the membership on 30 June", async () => {
			const { owner, club, memberId } = await setup("2029-03-01T00:00:00.000Z");

			const response = await pay(owner, club.id, memberId, { period: "HALF_YEAR", half: 1 });
			expect(response.status).toBe(200);
			expect(sarajevoDay(response.body.membership.endDate)).toBe("2031-06-30");
		});

		test("a half year payment needs the half", async () => {
			const { owner, club, memberId } = await setup();

			const response = await pay(owner, club.id, memberId, { period: "HALF_YEAR" });
			expect(response.status).toBe(400);
		});

		test("a payment never shortens a later end date", async () => {
			const { owner, club, memberId } = await setup("2040-01-01T00:00:00.000Z");

			const response = await pay(owner, club.id, memberId);
			expect(response.status).toBe(200);
			expect(await dbEndDate(memberId)).toBe("2040-01-01T00:00:00.000Z");
		});

		test("a member with no end date gets the end of the paid period", async () => {
			const { owner, club, memberId } = await setup(null);

			const response = await pay(owner, club.id, memberId);
			expect(response.status).toBe(200);
			expect(sarajevoDay(response.body.membership.endDate)).toBe("2031-12-31");
			expect(sarajevoDay((await dbEndDate(memberId)) as string)).toBe("2031-12-31");
		});

		test("deleting the only payment of a member with no end date clears the end date", async () => {
			const { owner, club, memberId } = await setup(null);
			const response = await pay(owner, club.id, memberId);

			await api(owner.cookie).delete(`/api/clubs/${club.id}/fee-payments/${response.body.payment.id}`);
			expect(await dbEndDate(memberId)).toBeNull();
		});

		test("a fee plan from another club gives 404", async () => {
			const { owner, club, memberId } = await setup();
			const otherClub = await createClub(owner);
			const plan = await api(owner.cookie).post(`/api/clubs/${otherClub.id}/fee-plans`, {
				name: "Other",
				period: "YEAR",
				amount: 30,
			});
			expect(plan.status).toBe(200);

			const response = await pay(owner, club.id, memberId, { feePlanId: plan.body.plan.id });
			expect(response.status).toBe(404);
		});

		test("a plain member gets 403 and an anonymous caller gets 401", async () => {
			const { member, club, memberId } = await setup();

			expect((await pay(member, club.id, memberId)).status).toBe(403);
			const anonymous = await api().post(`/api/clubs/${club.id}/members/${memberId}/payments`, {
				period: "YEAR",
				year: 2031,
				amount: 50,
				method: "cash",
			});
			expect(anonymous.status).toBe(401);
		});
	});

	describe("DELETE /clubs/:id/fee-payments/:paymentId", () => {
		test("deleting the payment restores the previous end date", async () => {
			const { owner, club, memberId } = await setup("2029-03-01T00:00:00.000Z");
			const response = await pay(owner, club.id, memberId);
			expect(await dbEndDate(memberId)).not.toBe("2029-03-01T00:00:00.000Z");

			const removed = await api(owner.cookie).delete(
				`/api/clubs/${club.id}/fee-payments/${response.body.payment.id}`,
			);
			expect(removed.status).toBe(200);
			expect(await dbEndDate(memberId)).toBe("2029-03-01T00:00:00.000Z");
		});

		test("deleting the later payment keeps the end date of an earlier one", async () => {
			const { owner, club, memberId } = await setup("2029-03-01T00:00:00.000Z");
			await pay(owner, club.id, memberId, { year: 2030 });
			const later = await pay(owner, club.id, memberId, { year: 2031 });

			const removed = await api(owner.cookie).delete(
				`/api/clubs/${club.id}/fee-payments/${later.body.payment.id}`,
			);
			expect(removed.status).toBe(200);
			expect(sarajevoDay((await dbEndDate(memberId)) as string)).toBe("2030-12-31");
		});

		test("deleting payments out of order restores the original end date", async () => {
			const { owner, club, memberId } = await setup("2029-03-01T00:00:00.000Z");
			const first = await pay(owner, club.id, memberId, { year: 2030 });
			const second = await pay(owner, club.id, memberId, { year: 2031 });
			const remove = (id: string) => api(owner.cookie).delete(`/api/clubs/${club.id}/fee-payments/${id}`);

			expect((await remove(first.body.payment.id)).status).toBe(200);
			expect(sarajevoDay((await dbEndDate(memberId)) as string)).toBe("2031-12-31");
			expect((await remove(second.body.payment.id)).status).toBe(200);
			expect(await dbEndDate(memberId)).toBe("2029-03-01T00:00:00.000Z");
		});

		test("deleting two half year payments restores the end date in either order", async () => {
			for (const firstToDelete of [1, 2]) {
				const { owner, club, memberId } = await setup("2029-03-01T00:00:00.000Z");
				const h1 = await pay(owner, club.id, memberId, { period: "HALF_YEAR", half: 1 });
				const h2 = await pay(owner, club.id, memberId, { period: "HALF_YEAR", half: 2 });
				const remove = (id: string) => api(owner.cookie).delete(`/api/clubs/${club.id}/fee-payments/${id}`);

				const order = firstToDelete === 1 ? [h1, h2] : [h2, h1];
				await remove(order[0]?.body.payment.id);
				await remove(order[1]?.body.payment.id);
				expect(await dbEndDate(memberId)).toBe("2029-03-01T00:00:00.000Z");
			}
		});

		test("two deletes at the same time leave no end date and no payments", async () => {
			for (let round = 0; round < 10; round++) {
				const { owner, club, memberId } = await setup(null);
				const first = await pay(owner, club.id, memberId, { year: 2031 });
				const second = await pay(owner, club.id, memberId, { year: 2032 });

				const results = await Promise.all(
					[first, second].map((row) =>
						api(owner.cookie).delete(`/api/clubs/${club.id}/fee-payments/${row.body.payment.id}`),
					),
				);

				expect(results.map((result) => result.status)).toEqual([200, 200]);
				expect(await dbEndDate(memberId)).toBeNull();
				const left = await testDb.unsafe(`SELECT id FROM "ClubFeePayment" WHERE "clubId" = '${club.id}'`);
				expect(left).toHaveLength(0);
			}
		});

		test("a plain member gets 403", async () => {
			const { owner, member, club, memberId } = await setup();
			const response = await pay(owner, club.id, memberId);

			const removed = await api(member.cookie).delete(
				`/api/clubs/${club.id}/fee-payments/${response.body.payment.id}`,
			);
			expect(removed.status).toBe(403);
		});
	});

	describe("fee plans", () => {
		test("a manager can create, update, list and delete a plan", async () => {
			const { owner, club } = await setup();

			const created = await api(owner.cookie).post(`/api/clubs/${club.id}/fee-plans`, {
				name: "Standard",
				period: "YEAR",
				amount: 60,
			});
			expect(created.status).toBe(200);
			const planId = created.body.plan.id as string;

			const updated = await api(owner.cookie).put(`/api/clubs/${club.id}/fee-plans/${planId}`, { amount: 70 });
			expect(updated.status).toBe(200);
			expect(updated.body.plan).toMatchObject({ name: "Standard", amount: 70 });

			const list = await api(owner.cookie).get(`/api/clubs/${club.id}/fee-plans`);
			expect(list.body.plans.map((plan: { id: string }) => plan.id)).toContain(planId);

			const removed = await api(owner.cookie).delete(`/api/clubs/${club.id}/fee-plans/${planId}`);
			expect(removed.status).toBe(200);
		});

		test("a plain member gets 403 and an anonymous caller gets 401", async () => {
			const { member, club } = await setup();

			expect((await api(member.cookie).get(`/api/clubs/${club.id}/fee-plans`)).status).toBe(403);
			expect(
				(
					await api(member.cookie).post(`/api/clubs/${club.id}/fee-plans`, {
						name: "X",
						period: "YEAR",
						amount: 1,
					})
				).status,
			).toBe(403);
			expect((await api().get(`/api/clubs/${club.id}/fee-plans`)).status).toBe(401);
		});
	});

	describe("payment lists", () => {
		test("GET /clubs/:id/fee-payments lists payments with the member and the plan", async () => {
			const { owner, member, club, memberId } = await setup();
			const plan = await api(owner.cookie).post(`/api/clubs/${club.id}/fee-plans`, {
				name: "Standard",
				period: "YEAR",
				amount: 50,
			});
			await pay(owner, club.id, memberId, { feePlanId: plan.body.plan.id });

			const year = new Date().getUTCFullYear();
			const response = await api(owner.cookie).get(`/api/clubs/${club.id}/fee-payments?year=${year}`);
			expect(response.status).toBe(200);
			expect(response.body.payments).toHaveLength(1);
			expect(response.body.payments[0]).toMatchObject({ planName: "Standard", user: { id: member.id } });
			expect(response.body.pagination.total).toBe(1);
		});

		test("a plain member gets 403 and an anonymous caller gets 401", async () => {
			const { member, club } = await setup();

			expect((await api(member.cookie).get(`/api/clubs/${club.id}/fee-payments`)).status).toBe(403);
			expect((await api().get(`/api/clubs/${club.id}/fee-payments`)).status).toBe(401);
		});

		test("GET /users/me/fee-payments returns only the payments of the caller", async () => {
			const { owner, member, club, memberId } = await setup();
			const other = await createUser();
			const otherMemberId = await addMember(club.id, other);
			await pay(owner, club.id, memberId);
			await pay(owner, club.id, otherMemberId);

			const response = await api(member.cookie).get("/api/users/me/fee-payments");
			expect(response.status).toBe(200);
			expect(response.body.payments).toHaveLength(1);
			expect(response.body.payments[0]).toMatchObject({ userId: member.id, club: { id: club.id } });
			expect((await api().get("/api/users/me/fee-payments")).status).toBe(401);
		});
	});

	describe("GET /clubs/:id/treasury", () => {
		test("rejects a year outside 2000 to 2100", async () => {
			const { owner, club } = await setup();

			expect((await api(owner.cookie).get(`/api/clubs/${club.id}/treasury?year=0000`)).status).toBe(400);
			expect((await api(owner.cookie).get(`/api/clubs/${club.id}/fee-payments?year=0000`)).status).toBe(400);
			expect((await api(owner.cookie).get(`/api/clubs/${club.id}/treasury?year=abc`)).status).toBe(400);
		});

		test("counts the cost of each paid attendee as event income", async () => {
			const { owner, club } = await setup();
			const event = await createEvent(owner, club.id, { costPerPerson: 15 });
			const payers = [await createUser(), await createUser(), await createUser()];
			for (const payer of payers) {
				await register(payer, event.id);
			}
			const list = await api(owner.cookie).get(`/api/events/${event.id}/registrations`);
			const attendeeIds = list.body.registrations.map(
				(row: { createdBy: { attendeeId: string } }) => row.createdBy.attendeeId,
			);
			for (const attendeeId of attendeeIds.slice(0, 2)) {
				const paid = await api(owner.cookie).put(`/api/events/${event.id}/attendees/${attendeeId}/payment`, {
					paid: true,
				});
				expect(paid.status).toBe(200);
			}

			const response = await api(owner.cookie).get(`/api/clubs/${club.id}/treasury`);
			expect(response.body.totals.events).toBe(30);
			expect(response.body.totals.balance).toBe(30);
		});

		test("sums fees and expenses for the year", async () => {
			const { owner, club, memberId } = await setup();
			await pay(owner, club.id, memberId, { amount: 100 });
			await api(owner.cookie).post(`/api/clubs/${club.id}/purchases`, { title: "Targets", amount: 42.5 });

			const year = new Date().getUTCFullYear();
			const response = await api(owner.cookie).get(`/api/clubs/${club.id}/treasury`);
			expect(response.status).toBe(200);
			expect(response.body.year).toBe(year);
			expect(response.body.years).toContain(year);
			expect(response.body.months).toHaveLength(12);
			expect(response.body.totals).toEqual({ fees: 100, events: 0, expenses: 42.5, balance: 57.5 });
		});

		test("a plain member gets 403 and an anonymous caller gets 401", async () => {
			const { member, club } = await setup();

			expect((await api(member.cookie).get(`/api/clubs/${club.id}/treasury`)).status).toBe(403);
			expect((await api().get(`/api/clubs/${club.id}/treasury`)).status).toBe(401);
		});
	});

	describe("GET /clubs/:id/members?unpaid=true", () => {
		test("a manager sees expired memberships and members with no end date", async () => {
			const { owner, member, club } = await setup("2020-01-01T00:00:00.000Z");
			const current = await createUser();
			await addMember(club.id, current, "2099-01-01T00:00:00.000Z");

			const response = await api(owner.cookie).get(`/api/clubs/${club.id}/members?unpaid=true`);
			expect(response.status).toBe(200);
			const ids = response.body.members.map((row: { userId: string }) => row.userId);
			// The owner has no end date, so the owner is in the list.
			expect(ids.sort()).toEqual([owner.id, member.id].sort());
		});

		test("a plain member gets the full list", async () => {
			const { member, club } = await setup("2020-01-01T00:00:00.000Z");

			const response = await api(member.cookie).get(`/api/clubs/${club.id}/members?unpaid=true`);
			expect(response.status).toBe(200);
			expect(response.body.members.length).toBe(2);
		});
	});
});
