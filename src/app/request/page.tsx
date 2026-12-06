import Link from "next/link";
import PageHeader from "@/components/PageHeader";
import { displayName, requireStaff } from "@/lib/auth";
import RoomSuggestions from "@/components/RoomSuggestions";
import { getDaySchedule, getFacultyStatus, getHolidays, getRooms } from "@/lib/data";
import { suggestRooms } from "@/lib/rooms";
import { sectionRows } from "@/lib/clashes";
import { createClient } from "@/lib/supabase/server";
import { addDays, bookableDates, DATE_RE, formatDate, todayIST } from "@/lib/time";
import RequestForm from "./RequestForm";

export const dynamic = "force-dynamic";

export default async function RequestPage({
  searchParams,
}: {
  searchParams: Promise<{ room?: string; date?: string; slot?: string }>;
}) {
  const sp = await searchParams;
  const person = await requireStaff();
  const date = sp.date && DATE_RE.test(sp.date) ? sp.date : "";
  // Opened from the menu with no slot picked: say how to pick one, rather than "This slot is not free"
  if (!date || !sp.room || !sp.slot) {
    return (
      <div className="mx-auto max-w-2xl">
        <div className="card p-8 text-center">
          <h1 className="text-xl font-semibold">Request a room</h1>
          <p className="muted mt-2 text-sm">
            Pick a free slot first: open Free slots, or a room&apos;s week, and click a free cell. The request form opens for that room and time.
          </p>
          <Link href={`/free${date ? `?date=${date}` : ""}`} className="btn-primary mt-6">See free slots</Link>
        </div>
      </div>
    );
  }
  // Requests are for slots still to come. Records of past events are kept by admins (Allot a room),
  // and the database refuses a request for a slot that has ended either way.
  if (date && date < todayIST()) {
    return (
      <div className="mx-auto max-w-2xl">
        <div className="card p-8 text-center">
          <h1 className="text-xl font-semibold">Past dates can&apos;t be requested</h1>
          <p className="muted mt-2 text-sm">
            {formatDate(date)} has gone by. Only admins can record an event or class that already took place
            {person.role === "admin" ? ", from Allot a room." : ". Ask the HoD or a Time Table Officer to add it."}
          </p>
          {person.role === "admin" ? (
            <Link href={`/admin/allot?date=${date}`} className="btn-primary mt-6">Record it on Allot a room</Link>
          ) : (
            <Link href="/free" className="btn-primary mt-6">See today&apos;s free slots</Link>
          )}
        </div>
      </div>
    );
  }
  // Everything the page needs, read at once rather than one after another
  const supabase = await createClient();
  const [holidays, daySchedule, rooms, { data: subjectRows }, status] = await Promise.all([
    getHolidays(),
    date ? getDaySchedule(date) : Promise.resolve([]),
    getRooms(),
    supabase.from("faculty_subjects").select("subject").eq("email", person.email).order("subject"),
    // What the requester is doing in each slot that day, for clash warnings
    person.initials && date ? getFacultyStatus(date) : Promise.resolve(null),
  ]);
  const day = holidays.has(date) ? [] : daySchedule;
  const row = day.find((r) => r.room_id === sp.room && String(r.slot_id) === sp.slot);
  // Free rooms like the one asked for, at the same time
  const isFree = (roomId: string, slotId: number) => day.some((r) => r.room_id === roomId && r.slot_id === slotId && r.status === "free" && !r.ended);
  const like = rooms.find((r) => r.id === sp.room);
  const alternatives = row ? suggestRooms(rooms, isFree, [row.slot_id], like) : [];
  const requestHref = (roomId: string) => `/request?room=${encodeURIComponent(roomId)}&date=${date}&slot=${row?.slot_id}`;

  if (!row || row.status !== "free" || row.ended) {
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <div className="card p-8 text-center">
          <h1 className="text-xl font-semibold">This slot is not free</h1>
          <p className="muted mt-2 text-sm">
            {alternatives.length ? `${like?.name ?? "This room"} is taken then, but these rooms are free at the same time.` : "Only free slots can be requested. Pick another one from the list."}
          </p>
          <Link href={`/free${date ? `?date=${date}` : ""}`} className={alternatives.length ? "btn-secondary mt-6" : "btn-primary mt-6"}>
            See all free slots
          </Link>
        </div>
        {!row?.ended && <RoomSuggestions title={`Free at ${row?.slot_label ?? "that time"}`} hint="Most like the room you picked first: same kind of room, enough seats, projector, same block." items={alternatives} href={requestHref} />}
      </div>
    );
  }

  const roomDay = day
    .filter((r) => r.room_id === row.room_id)
    .map((r) => ({ id: r.slot_id, label: r.slot_label, status: r.status, ended: r.ended, subject: r.subject }));

  const subjects = (subjectRows ?? []).map((r) => r.subject as string);
  // The same weekday in the following weeks, while bookings are open (holidays are refused when sent)
  const open = bookableDates();
  const weeks = [1, 2, 3].map((k) => addDays(date, 7 * k)).filter((d) => open.includes(d) && !holidays.has(d)).map((d) => ({ date: d, label: formatDate(d) }));
  const busy = (status ?? []).filter((f) => f.initials === person.initials && f.busy).map((f) => ({ slot_id: f.slot_id, activity: f.activity, room_id: f.room_id }));

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Request a room" subtitle={`Requesting as ${displayName(person)} (${person.email})`} />
      <div className="card mb-6 grid grid-cols-2 divide-x divide-brand-100 dark:divide-brand-900">
        {[
          ["Room", row.room_name],
          ["Date", formatDate(date)],
        ].map(([k, v]) => (
          <div key={k} className="p-4">
            <div className="muted text-xs">{k}</div>
            <div className="mt-0.5 font-medium">{v}</div>
          </div>
        ))}
      </div>
      <RequestForm room={row.room_id} date={date} initialSlot={row.slot_id} slots={roomDay} email={person.email} subjects={subjects} busy={busy} day={sectionRows(day)} weeks={weeks} />
      <div className="mt-6">
        <RoomSuggestions
          title="Other rooms free then"
          hint={`Rooms like ${row.room_name} that are free at ${row.slot_label}, in case another suits you better.`}
          items={alternatives}
          href={requestHref}
        />
      </div>
    </div>
  );
}
