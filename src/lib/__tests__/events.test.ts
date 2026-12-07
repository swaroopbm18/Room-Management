import { describe, expect, it } from "vitest";
import type { Day } from "../affected";
import { eventPlaces, groupEvents, sectionRemovalPlaces } from "../events";
import type { ScheduleRow, Slot, UpcomingRow } from "../types";

// Two different events both named "Event" on the same day (as on 9 Dec 2026)
const slots = [1, 2, 3].map((id) => ({ id, label: `S${id}`, starts: `0${id}:00`, ends: `0${id}:55` })) as unknown as Slot[];
const MBA = "MBA -Department - Request by Dr. Shubha Muralidhar";
const MOU = "MoU Event - The LAB Collaboration";
const up = (date: string, room_id: string, slot_id: number, reason: string, kind: UpcomingRow["kind"] = "event"): UpcomingRow => ({
  date,
  room_id,
  slot_id,
  kind,
  title: kind === "event" ? "Event" : "DBMS-3E",
  faculty_name: null,
  reason,
});

describe("groupEvents", () => {
  it("gives two events with the same name but different descriptions a card each", () => {
    const rows = [up("2026-12-08", "MBA-CR01", 1, MBA), up("2026-12-09", "MBA-CR01", 1, MBA), up("2026-12-09", "MEL-SH", 2, MOU)];
    const events = groupEvents(rows, slots);
    expect(events.map((e) => [e.title, e.reason, e.days.map((d) => d.date)])).toEqual([
      ["Event", MBA, ["2026-12-08", "2026-12-09"]],
      ["Event", MOU, ["2026-12-09"]],
    ]);
  });
});

describe("eventPlaces", () => {
  const row = (room_id: string, slot_id: number, status: ScheduleRow["status"], subject: string, reason: string) =>
    ({ room_id, slot_id, status, subject, reason }) as ScheduleRow;
  const days = [
    {
      date: "2026-12-09",
      schedule: [
        row("MBA-CR01", 1, "event", "Event", MBA),
        row("MEL-SH", 2, "event", "Event", MOU),
        row("MEL-CR-01", 1, "booked", "DBMS-3B", "Moved from MBA-CR01 for Event"),
      ],
    },
  ] as unknown as Day[];

  it("with a description, takes only that event's rooms and the classes moved out of them", () => {
    expect(eventPlaces("Event", ["2026-12-09"], days, MOU)).toEqual([{ room: "MEL-SH", date: "2026-12-09", slots: [2] }]);
    expect(eventPlaces("Event", ["2026-12-09"], days, MBA).map((p) => p.room)).toEqual(["MBA-CR01", "MEL-CR-01"]);
  });

  it("without one, takes every booking with the name (as before)", () => {
    expect(eventPlaces("Event", ["2026-12-09"], days).map((p) => p.room)).toEqual(["MBA-CR01", "MEL-SH", "MEL-CR-01"]);
  });
});

describe("sectionRemovalPlaces", () => {
  const row = (room_id: string, slot_id: number, status: ScheduleRow["status"], subject: string | null, reason: string | null) =>
    ({ room_id, slot_id, status, subject, reason }) as ScheduleRow;
  const title = "Skill Lab - 3B/3D";
  const days = [
    {
      date: "2026-12-09",
      schedule: [
        row("MEL-LAB-01", 1, "event", title, "Hands-on session"),
        row("MEL-LAB-01", 2, "event", title, "Hands-on session"),
        row("MEL-CR-03", 1, "free", null, "3B at Skill Lab"),
        row("MEL-CR-04", 1, "free", null, "3D at Skill Lab"),
        row("MEL-CR-05", 1, "free", null, "3B at Other Lab"),
      ],
    },
    { date: "2026-12-10", schedule: [row("MEL-CR-03", 1, "free", null, "3B at Skill Lab")] },
  ] as unknown as Day[];

  it("finds its own rooms to rename and only the removed sections' released classes on its days", () => {
    expect(sectionRemovalPlaces(title, "Hands-on session", ["2026-12-09"], days, ["3B"])).toEqual({
      own: [{ room: "MEL-LAB-01", date: "2026-12-09", slots: [1, 2] }],
      released: [{ room: "MEL-CR-03", date: "2026-12-09", slots: [1] }],
    });
  });
});
