import { describe, expect, it } from "vitest";
import { canSee, navFor } from "./nav";

describe("navigation by role", () => {
  it("gives the kitchen only what a service needs", () => {
    expect(navFor("kitchen").map((i) => i.href)).toEqual(["/orders", "/dishes", "/account"]);
  });

  it("gives every role a way to its own account, where sign out lives", () => {
    // Kitchen nav is too short to fill the mobile tab bar, so the More sheet
    // that carries Sign out for owners never appears. The Account tab is
    // their only way out on a phone.
    expect(navFor("kitchen").map((i) => i.href)).toContain("/account");
    for (const role of ["owner", "kitchen", "platform_admin"] as const) {
      expect(canSee(role, "/account")).toBe(true);
    }
  });

  it("keeps the owner's thirteen sections", () => {
    expect(navFor("owner")).toHaveLength(13);
    expect(navFor("owner").map((i) => i.href)).toContain("/billing");
  });

  it("adds our section for platform admins only", () => {
    expect(navFor("platform_admin").map((i) => i.href)).toContain("/admin");
    expect(navFor("owner").map((i) => i.href)).not.toContain("/admin");
  });

  it("keeps the kitchen out of every money screen", () => {
    for (const path of ["/billing", "/sales", "/insights", "/settings", "/qr", "/merch", "/appearance", "/dashboard", "/tables", "/parcels", "/menu"]) {
      expect(canSee("kitchen", path)).toBe(false);
    }
  });

  it("gives owners and admins the product tour, and not the kitchen", () => {
    expect(navFor("owner").map((i) => i.href)).toContain("/tutorial");
    expect(canSee("owner", "/tutorial")).toBe(true);
    expect(canSee("platform_admin", "/tutorial")).toBe(true);
    expect(canSee("kitchen", "/tutorial")).toBe(false);
    expect(navFor("kitchen").map((i) => i.href)).not.toContain("/tutorial");
  });

  it("lets the kitchen reach its own screens", () => {
    expect(canSee("kitchen", "/orders")).toBe(true);
    expect(canSee("kitchen", "/dishes")).toBe(true);
  });

  it("keeps owners off the kitchen-only dish screen", () => {
    expect(canSee("owner", "/dishes")).toBe(false);
  });

  it("has no screen that prints from a browser tab any more", () => {
    for (const role of ["owner", "kitchen", "platform_admin"] as const) {
      expect(canSee(role, "/station")).toBe(false);
    }
  });
});

describe("the printing settings screen", () => {
  it("is the owner's, and not the kitchen's", () => {
    // This passes today with no nav.ts change — `canSee` matches by prefix
    // and "/settings" is already in the owner and admin lists. It is here
    // as a REGRESSION GUARD, not as a test of new work: it fails the day
    // someone drops "/settings" from an owner's list or grants it to the
    // kitchen, either of which would silently change who sees this page.
    expect(canSee("owner", "/settings/printing")).toBe(true);
    expect(canSee("platform_admin", "/settings/printing")).toBe(true);
    expect(canSee("kitchen", "/settings/printing")).toBe(false);
  });

  it("hangs off Settings rather than taking its own nav entry", () => {
    expect(navFor("owner").map((n) => n.href)).not.toContain("/settings/printing");
  });
});
