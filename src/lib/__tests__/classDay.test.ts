import { describe, expect, it } from "vitest";
import { ALL_CLASSES, classDay } from "../classDay";
import type { DayCell } from "../skillLab";
import { SLOTS, day, row } from "./fixtures";

const cell = (room: string, slot: number, subject: string): DayCell => ({ room_id: room, slot_id: slot, subject, faculty_initials: ["AAA"], is_department: false });
const see = (room: string, slot: number) => row(room, slot, "cie", "SEE MBA");
const moved = (room: string, slot: number, subject: string, from: string) => row(room, slot, "booked", subject, { reason: `Moved from ${from}` });
const dropped = (room: string, slot: number, sems: string) => row(room, slot, "free", null, { reason: `Class dropped: Cancelled for SEE: SEE, semester ${sems}` });

describe("classDay and exams", () => {
  it("does not call a class cancelled when an exam for another semester takes its room", () => {
    const lines = classDay(ALL_CLASSES, [cell("CR-1", 1, "DBMS-3A")], day([see("CR-1", 1)]), SLOTS);
    expect(lines).toEqual([expect.objectContaining({ subject: "DBMS-3A", state: "taken", note: "SEE MBA (SEE)" })]);
  });

  it("lists a class moved out of a room an exam took as moved", () => {
    const lines = classDay(ALL_CLASSES, [cell("CR-1", 1, "MML-3C")], day([see("CR-1", 1), moved("CR-2", 1, "MML-3C", "CR-1")]), SLOTS);
    expect(lines).toEqual([expect.objectContaining({ subject: "MML-3C", state: "extra", room: "CR-2", note: "Moved from CR-1" })]);
  });

  it("reads a class of a semester off for an exam as one exam line, even if it was moved", () => {
    const tt = [cell("CR-1", 1, "MML-3C"), cell("CR-2", 2, "DBMS-3A"), cell("LAB-1", 3, "COA-3A")];
    const sched = day([see("CR-1", 1), moved("CR-2", 1, "MML-3C", "CR-1"), dropped("CR-2", 2, "3"), see("LAB-1", 3), moved("CR-1", 4, "COA-3A", "LAB-1, 10:10 AM – 11:05 AM")]);
    const lines = classDay(ALL_CLASSES, tt, sched, SLOTS);
    expect(lines).toEqual([expect.objectContaining({ subject: "Semester 3", state: "exam", slotIds: [1, 2, 3], note: "SEE: classes cancelled" })]);
  });

  it("keeps another semester's moved class when only semester 3 is off", () => {
    const tt = [cell("CR-1", 1, "DEL-5C")];
    const lines = classDay(ALL_CLASSES, tt, day([see("CR-1", 1), moved("CR-2", 1, "DEL-5C", "CR-1"), dropped("LAB-1", 2, "3")]), SLOTS);
    expect(lines).toEqual([expect.objectContaining({ subject: "DEL-5C", state: "extra" })]);
  });
});
