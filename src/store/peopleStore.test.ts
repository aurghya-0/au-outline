import { describe, expect, it } from "vitest";
import { PeopleStore } from "./peopleStore";

function sync(a: PeopleStore, b: PeopleStore): void {
  for (let i = 0; i < 2; i++) {
    const ua = a.exportUpdate();
    const ub = b.exportUpdate();
    a.importUpdate(ub);
    b.importUpdate(ua);
  }
}

describe("PeopleStore", () => {
  it("creates, updates and validates profiles with stable ids", () => {
    const store = PeopleStore.create();
    const alice = store.createPerson(
      { name: "Alice", email: "alice@example.com", phone: "+1 555 0100", designation: "PM", relation: "Client", notes: "Met at launch" },
      "dev-a",
      1000,
    );
    expect(alice.id).toMatch(/^p_/);
    expect(store.getPerson(alice.id)).toMatchObject({ name: "Alice", email: "alice@example.com" });
    expect(() => store.createPerson({ name: "" })).toThrow(/Name/);
    expect(() => store.updatePerson(alice.id, { email: "nope" })).toThrow(/Email/);
    const renamed = store.updatePerson(alice.id, { name: "Alicia", phone: "+1 555 0101" }, "dev-a", 2000)!;
    expect(renamed.person).toMatchObject({ id: alice.id, name: "Alicia", phone: "+1 555 0101" });
    expect(renamed.rename).toMatchObject({
      personId: alice.id,
      deviceId: "dev-a",
      fromName: "Alice",
      toName: "Alicia",
    });
    expect(store.updatePerson(alice.id, { name: "Alicia" }, "dev-a", 3000)?.rename).toBeNull();
    store.close();
  });

  it("merges independent offline adds and field edits, and tombstones never resurrect", () => {
    const a = PeopleStore.create();
    const b = PeopleStore.create();
    const alice = a.createPerson({ name: "Alice", email: "a@example.com" }, "dev-a", 1000);
    sync(a, b);
    a.updatePerson(alice.id, { designation: "Design" }, "dev-a", 2000);
    b.updatePerson(alice.id, { notes: "Likes tea" }, "dev-b", 2100);
    const bob = b.createPerson({ name: "Bob" }, "dev-b", 2200);
    sync(a, b);
    expect(a.getPerson(alice.id)).toMatchObject({ designation: "Design", notes: "Likes tea" });
    expect(b.getPerson(alice.id)).toMatchObject({ designation: "Design", notes: "Likes tea" });
    expect(a.getPerson(bob.id)).toMatchObject({ name: "Bob" });

    const tombstone = a.deletePerson(alice.id, "dev-a", 3000)!;
    expect(tombstone).toMatchObject({ personId: alice.id, name: "Alice", deviceId: "dev-a" });
    expect(a.getPerson(alice.id)).toBeNull();
    expect(a.isTombstoned(alice.id)).toBe(true);
    sync(a, b);
    expect(b.getPerson(alice.id)).toBeNull();
    expect(b.getTombstone(alice.id)?.name).toBe("Alice");
    expect(b.listPeople().map((p) => p.name)).toEqual(["Bob"]);
    // Stale offline edit cannot bring the deleted profile back.
    b.updatePerson(alice.id, { name: "Ghost" }, "dev-b", 4000);
    sync(a, b);
    expect(a.getPerson(alice.id)).toBeNull();
    expect(b.getPerson(alice.id)).toBeNull();
    a.close();
    b.close();
  });

  it("resolves concurrent renames deterministically and round-trips snapshots", () => {
    const a = PeopleStore.create();
    const b = PeopleStore.create();
    const person = a.createPerson({ name: "Alice" }, "dev-a", 1000);
    sync(a, b);
    const ra = a.updatePerson(person.id, { name: "Alicia" }, "dev-a", 2000)!.rename!;
    const rb = b.updatePerson(person.id, { name: "Ally" }, "dev-b", 2000)!.rename!;
    sync(a, b);
    const finalA = a.getPerson(person.id)!;
    const finalB = b.getPerson(person.id)!;
    expect(finalA.name).toBe(finalB.name);
    expect([ra.toName, rb.toName]).toContain(finalA.name);
    expect(finalA.nameState.opId).toBe(finalB.nameState.opId);
    expect(finalA.nameState.deviceId).toBe(finalB.nameState.deviceId);

    const reloaded = PeopleStore.load(a.save());
    expect(reloaded.getPerson(person.id)).toEqual(finalA);
    a.close();
    b.close();
    reloaded.close();
  });
});
