import { describe, expect, it } from "vitest";

import { isFinalLoadDeliveryMovement } from "./trip-cod-eligibility";

const movement = (id: string, loadId: string, status: string) => ({
  id,
  loadId,
  status,
});

describe("isFinalLoadDeliveryMovement", () => {
  it("allows the only picked-up movement for a load", () => {
    expect(
      isFinalLoadDeliveryMovement({
        movementId: "movement-1",
        loadId: "load-1",
        movements: [movement("movement-1", "load-1", "PickedUp")],
      })
    ).toBe(true);
  });

  it("refuses the first of two undelivered VINs", () => {
    expect(
      isFinalLoadDeliveryMovement({
        movementId: "movement-1",
        loadId: "load-1",
        movements: [
          movement("movement-1", "load-1", "PickedUp"),
          movement("movement-2", "load-1", "PickedUp"),
        ],
      })
    ).toBe(false);
  });

  it("allows the final VIN after every sibling is delivered", () => {
    expect(
      isFinalLoadDeliveryMovement({
        movementId: "movement-2",
        loadId: "load-1",
        movements: [
          movement("movement-1", "load-1", "Delivered"),
          movement("movement-2", "load-1", "PickedUp"),
          movement("other-load", "load-2", "Planned"),
        ],
      })
    ).toBe(true);
  });

  it("fails closed for an absent, delivered, or mismatched candidate", () => {
    const movements = [movement("movement-1", "load-1", "Delivered")];
    expect(
      isFinalLoadDeliveryMovement({
        movementId: "missing",
        loadId: "load-1",
        movements,
      })
    ).toBe(false);
    expect(
      isFinalLoadDeliveryMovement({
        movementId: "movement-1",
        loadId: "load-1",
        movements,
      })
    ).toBe(false);
    expect(
      isFinalLoadDeliveryMovement({
        movementId: "movement-1",
        loadId: "load-2",
        movements,
      })
    ).toBe(false);
  });
});

it('pickup collection attaches to the final pickup, never a delivery or a sibling still waiting', () => {
  const movements = [{ id: 'first', loadId: 'load', status: 'PickedUp' }, { id: 'last', loadId: 'load', status: 'Planned' }];
  expect(isFinalLoadDeliveryMovement({ stage: 'Pickup', movementId: 'last', loadId: 'load', movements })).toBe(true);
  expect(isFinalLoadDeliveryMovement({ stage: 'Delivery', movementId: 'last', loadId: 'load', movements })).toBe(false);
  expect(isFinalLoadDeliveryMovement({ stage: 'Pickup', movementId: 'last', loadId: 'load', movements: movements.map((m) => ({ ...m, status: 'Planned' })) })).toBe(false);
});

it.each(['PickedUp', 'OnDeck', 'Delivered'])('allows final COP pickup beside a %s sibling', (status) => {
  const movements = [movement('first', 'load', status), movement('last', 'load', 'Planned')];
  expect(isFinalLoadDeliveryMovement({ stage: 'Pickup', movementId: 'last', loadId: 'load', movements })).toBe(true);
});

it('does not treat an OnDeck sibling as delivered or replay its pickup', () => {
  const movements = [movement('first', 'load', 'OnDeck'), movement('last', 'load', 'PickedUp')];
  expect(isFinalLoadDeliveryMovement({ stage: 'Delivery', movementId: 'last', loadId: 'load', movements })).toBe(false);
  expect(isFinalLoadDeliveryMovement({ stage: 'Pickup', movementId: 'first', loadId: 'load', movements })).toBe(false);
});
