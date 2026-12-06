import { unstable_cache } from "next/cache";
import { cache } from "react";
import { cookies } from "next/headers";
import { createClient as createPlainClient } from "@supabase/supabase-js";
import { createClient } from "./supabase/server";
import { semestersOf, type Cell } from "./classTimetable";
import { setMakeupSundays } from "./time";
import type { PublicRequest, Room, ScheduleRow, Slot, UpcomingRow } from "./types";
import type { TimetablePdf } from "./timetablePdfs";

/**
 * The most rows the database API returns for one call (Supabase's "Max rows" setting, 1000 by
 * default). A longer answer is cut off at this many rows without any error.
 */
export const API_MAX_ROWS = 1000;

// Rooms and slots are public and almost never change, so they are cached for an hour
// instead of being fetched on every page.
const publicClient = () => createPlainClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });

export const getSlots = unstable_cache(async (): Promise<Slot[]> => {
  const supabase = publicClient();
  const { data, error } = await supabase.from("slots").select("*").order("starts");
  if (error) throw new Error(error.message);
  return (data ?? []).map((s) => ({ ...s, starts: s.starts.slice(0, 5), ends: s.ends.slice(0, 5) }));
}, ["slots"], { revalidate: 3600 });

/** Every room, archived ones included (for history, usage and the Room details page). */
export const getAllRooms = unstable_cache(async (): Promise<Room[]> => {
  const supabase = publicClient();
  const { data, error } = await supabase.from("rooms").select("*").order("sort_order");
  if (error) throw new Error(error.message);
  return data ?? [];
}, ["rooms"], { revalidate: 3600, tags: ["rooms"] });

type Db = Awaited<ReturnType<typeof createClient>>;

type Rows<T> = { data: T[] | null; error: { message: string } | null };

/**
 * Every row of a read, a page at a time: the API stops at API_MAX_ROWS rows without saying so.
 * `page` must sort the rows the same way on every call, so that the pages don't overlap.
 */
export async function allPages<T>(page: (from: number, to: number) => PromiseLike<Rows<T>>): Promise<Rows<T>> {
  const out: T[] = [];
  for (let from = 0; ; from += API_MAX_ROWS) {
    const { data, error } = await page(from, from + API_MAX_ROWS - 1);
    if (error) return { data: null, error };
    out.push(...(data ?? []));
    if ((data ?? []).length < API_MAX_ROWS) return { data: out, error: null };
  }
}

/**
 * The whole week's timetable in force on a date (every room, weekday and slot). With `all`, the
 * semesters switched off are included too (admins only). Close to a thousand cells for a full
 * department, so it is read in pages.
 */
export function getTimetableAll<T>(supabase: Db, date: string, all = false): Promise<Rows<T>> {
  return allPages<T>((from, to) =>
    supabase
      .rpc("get_timetable_all", all ? { p_date: date, p_all: true } : { p_date: date })
      .order("weekday")
      .order("slot_id")
      .order("room_id")
      .order("subject")
      .range(from, to) as unknown as PromiseLike<Rows<T>>,
  );
}

/**
 * The timetable for the admin editors and the backup: every class, the semesters switched off
 * included (admins only).
 */
export async function getEditorTimetable<T>(supabase: Db, fn: "get_timetable" | "get_timetable_all", date: string): Promise<Rows<T>> {
  if (fn === "get_timetable_all") return getTimetableAll<T>(supabase, date, true);
  return (await supabase.rpc(fn, { p_date: date, p_all: true })) as Rows<T>;
}

/**
 * The semesters and their classes (3rd: 3A 3B 3C) in the timetable on a date, for the class
 * pickers on the home page, CIE week and Class changes. Cached for 10 minutes, since timetable
 * edits only take effect from the next day.
 */
export const getClassSemesters = unstable_cache(async (date: string) => {
  const { data, error } = await getTimetableAll<Cell>(publicClient() as unknown as Db, date);
  if (error) throw new Error(error.message);
  return semestersOf([...new Set(((data ?? []) as Cell[]).filter((c) => !c.is_department).map((c) => c.subject))]).semesters;
}, ["class-semesters"], { revalidate: 600, tags: ["public-data"] });

/** The rooms in use: archived rooms are left out of booking and schedule pages. */
export async function getRooms(): Promise<Room[]> {
  return (await getAllRooms()).filter((r) => !r.archived);
}

/**
 * Students (not signed in) all see the same day, so for them the day's rooms, the upcoming events
 * and free/busy faculty are cached for a minute and shared, instead of read on every visit. Every
 * admin change clears the cache at once (refreshPages() in app/actions/shared.ts). Signed-in
 * faculty and admins always read live, since their view marks their own classes.
 */
const PUBLIC = { revalidate: 60, tags: ["public-data"] };

async function signedOut(): Promise<boolean> {
  const store = await cookies();
  return !store.getAll().some((c) => c.name.startsWith("sb-") && c.name.includes("-auth-token"));
}

async function publicRpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await publicClient().rpc(fn, args);
  if (error) throw new Error(error.message);
  return (data ?? []) as T;
}

const cachedDaySchedule = unstable_cache((date: string) => publicRpc<ScheduleRow[]>("get_day_schedule", { p_date: date }), ["public-day-schedule"], PUBLIC);
/** Upcoming bookings, in pages: a CIE week alone can fill most of the API's row limit. */
const upcomingRows = (db: Db, days: number) =>
  allPages<UpcomingRow>((from, to) =>
    db.rpc("upcoming_bookings", { p_days: days }).order("date").order("slot_id").order("room_id").range(from, to) as unknown as PromiseLike<Rows<UpcomingRow>>,
  );
const cachedUpcoming = unstable_cache(async (days: number) => {
  const { data, error } = await upcomingRows(publicClient() as unknown as Db, days);
  if (error) throw new Error(error.message);
  return data ?? [];
}, ["public-upcoming"], PUBLIC);
const cachedFacultyStatus = unstable_cache((date: string) => publicRpc<FacultySlotStatus[]>("faculty_status", { p_date: date }), ["public-faculty-status"], PUBLIC);

export async function getDaySchedule(date: string): Promise<ScheduleRow[]> {
  if (await signedOut()) return cachedDaySchedule(date);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_day_schedule", { p_date: date });
  if (error) throw new Error(error.message);
  return (data ?? []) as ScheduleRow[];
}

export type MyClass = Pick<ScheduleRow, "room_id" | "room_name" | "slot_id" | "slot_label" | "status" | "subject" | "ended"> & { date: string };

/**
 * The signed-in faculty member's classes and bookings from one date to another, in one call.
 */
export async function getMySchedule(from: string, to: string): Promise<MyClass[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("my_schedule", { p_from: from, p_to: to });
  if (error) throw new Error(error.message);
  return (data ?? []) as MyClass[];
}

/** Upcoming events and bookings, or null if they can't be read. */
export async function getUpcomingBookings(days: number): Promise<UpcomingRow[] | null> {
  if (await signedOut()) return cachedUpcoming(days).catch(() => null);
  const supabase = await createClient();
  const { data, error } = await upcomingRows(supabase, days);
  return error ? null : (data ?? []);
}

/**
 * Requests for one room (or every room, with null) from one date to another, readable by anyone.
 * Null if they can't be read.
 */
export async function getSlotRequests(room: string | null, from: string, to: string): Promise<PublicRequest[] | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("slot_requests", { p_room: room, p_from: from, p_to: to });
  return error ? null : ((data ?? []) as PublicRequest[]);
}

export type FacultySlotStatus = {
  initials: string;
  name: string;
  cluster: "A" | "B" | null;
  slot_id: number;
  busy: boolean;
  activity: string | null;
  room_id: string | null;
};

/** Every faculty member, free or busy, in every slot of a date. Null if it can't be read. */
export async function getFacultyStatus(date: string): Promise<FacultySlotStatus[] | null> {
  if (await signedOut()) return cachedFacultyStatus(date).catch(() => null);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("faculty_status", { p_date: date });
  return error ? null : ((data ?? []) as FacultySlotStatus[]);
}

/**
 * Several dates in one database call (migration 0045), each date's rows in the order of `dates`.
 * Null when one call a day is better: a single date, or a database without 0045 yet.
 *
 * A week of rooms or faculty is more than the API's row limit (20 rooms × 8 slots × 7 days is
 * already 1,120 rows), and the rows past the limit were silently dropped: a room's week showed
 * one day with only its first slots. So an answer that reaches the limit is read again in
 * smaller groups of dates, each small enough to come back whole.
 */
async function manyDates<T>(fn: string, dates: string[]): Promise<T[][] | null> {
  if (dates.length < 2) return null;
  const supabase = await createClient();
  const unique = [...new Set(dates)];
  const read = async (group: string[]): Promise<(T & { on_date: string })[] | null> => {
    const { data, error } = await supabase.rpc(fn, { p_dates: group });
    if (error) return null;
    const rows = (data ?? []) as (T & { on_date: string })[];
    if (rows.length < API_MAX_ROWS) return rows;
    // Cut off. One date over the limit can't be split, so leave it to the one-day reads.
    if (group.length === 1) return null;
    // Size the groups from the fullest date seen, and halve again if that was too hopeful
    const perDate = Math.max(...countBy(rows, (r) => r.on_date).values());
    const size = Math.max(1, Math.min(Math.ceil(group.length / 2), Math.floor((API_MAX_ROWS - 1) / perDate)));
    const parts = await Promise.all(chunks(group, size).map(read));
    return parts.some((p) => p === null) ? null : parts.flat() as (T & { on_date: string })[];
  };
  const rows = await read(unique);
  if (!rows) return null;
  const by = new Map<string, T[]>(unique.map((d) => [d, []]));
  for (const r of rows) by.get(r.on_date)?.push(r);
  return dates.map((d) => by.get(d)!);
}

function countBy<T>(items: T[], key: (t: T) => string): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of items) out.set(key(t), (out.get(key(t)) ?? 0) + 1);
  return out;
}

function chunks<T>(items: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
}

/** The day's rooms on each date, in the order of `dates`. Students share the per-day cache instead. */
export async function getDaySchedules(dates: string[]): Promise<ScheduleRow[][]> {
  return ((await signedOut()) ? null : await manyDates<ScheduleRow>("get_day_schedule_many", dates)) ?? Promise.all(dates.map(getDaySchedule));
}

/** Free and busy faculty on each date, in the order of `dates` (null where it can't be read). Students share the per-day cache instead. */
export async function getFacultyStatuses(dates: string[]): Promise<(FacultySlotStatus[] | null)[]> {
  return ((await signedOut()) ? null : await manyDates<FacultySlotStatus>("faculty_status_many", dates)) ?? Promise.all(dates.map(getFacultyStatus));
}

export type TimetableCell = { room_id: string; slot_id: number; subject: string; faculty_initials: string[]; faculty_name: string; is_department: boolean };

/** The timetable in force on each date (day swaps applied), in the order of `dates`. */
export async function getTimetables(dates: string[]): Promise<TimetableCell[][]> {
  const many = await manyDates<TimetableCell>("get_timetable_many", dates);
  if (many) return many;
  const supabase = await createClient();
  return Promise.all(dates.map(async (d) => ((await supabase.rpc("get_timetable", { p_date: d })).data ?? []) as TimetableCell[]));
}

export type Holiday = { date: string; name: string };

/**
 * The calendar (holidays and day swaps) is read on nearly every page but changes a few times a
 * term, so it is cached across requests. Every admin change that can touch it clears the
 * "calendar" tag (see refreshPages() in app/actions/shared.ts); the 5-minute expiry covers edits made straight in
 * the database. The start date is part of the cache key, so the window moves each day.
 */
const CALENDAR = { revalidate: 300, tags: ["calendar"] };

const cachedHolidays = unstable_cache(async (from: string): Promise<Holiday[]> => {
  const { data, error } = await publicClient().from("holidays").select("date, name").gte("date", from);
  if (error) throw new Error(error.message);
  return (data ?? []) as Holiday[];
}, ["holidays"], CALENDAR);

const cachedDayOrders = unstable_cache(async (from: string): Promise<DayOrder[]> => {
  const { data, error } = await publicClient().from("day_orders").select("date, follows, note").gte("date", from);
  if (error) throw new Error(error.message);
  return (data ?? []) as DayOrder[];
}, ["day-orders"], CALENDAR);

/**
 * Holidays from two weeks ago on. Also loads the make-up Sundays into lib/time, so
 * isClosedSunday(), workingDay() and the date lists treat them as working days on every page
 * that reads holidays. Read once per request, from the cache above.
 */
export const getHolidays = cache(async (): Promise<Map<string, string>> => {
  const [holidays, orders] = await Promise.all([cachedHolidays(recent()).catch(() => [] as Holiday[]), getDayOrders()]);
  setMakeupSundays([...orders.values()].map((o) => [o.date, o.follows]));
  return new Map(holidays.map((h) => [h.date, h.name]));
});

/** Two weeks back, so last week's holidays and swaps still show. */
const recent = () => new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10);

export type DayOrder = { date: string; follows: number; note: string };

/** Days that run another weekday's timetable, from two weeks ago on. Read once per request, from the cache. */
export const getDayOrders = cache(async (): Promise<Map<string, DayOrder>> => {
  const orders = await cachedDayOrders(recent()).catch(() => [] as DayOrder[]);
  return new Map(orders.map((o) => [o.date, o]));
});

export type Notice = { id: number; message: string; starts_on: string; ends_on: string };

async function readNotices(from: string): Promise<Notice[]> {
  const { data } = await publicClient().from("notices").select("id, message, starts_on, ends_on").gte("ends_on", from).order("starts_on");
  return (data ?? []) as Notice[];
}

async function readTimetablePdfs(): Promise<TimetablePdf[]> {
  const { data } = await publicClient().from("timetable_pdfs").select("*").order("key");
  return (data ?? []) as TimetablePdf[];
}

// Shared by everyone not signed in, like the day's rooms above; every save clears them
const cachedNotices = unstable_cache(readNotices, ["public-notices"], PUBLIC);
const cachedTimetablePdfs = unstable_cache(readTimetablePdfs, ["public-timetable-pdfs"], PUBLIC);

/** Notices that haven't ended yet, soonest first. */
export async function getNotices(from: string): Promise<Notice[]> {
  return (await signedOut()) ? cachedNotices(from) : readNotices(from);
}

/** The uploaded timetable PDFs (see timetablePdfs.ts). */
export async function getTimetablePdfs(): Promise<TimetablePdf[]> {
  return (await signedOut()) ? cachedTimetablePdfs() : readTimetablePdfs();
}
