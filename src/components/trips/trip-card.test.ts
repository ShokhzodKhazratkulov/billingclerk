import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { TripListItem, UnplannedFreightItem } from "@/lib/trips/types";
import { TripCard } from "./trip-card";
import { UnplannedFreightRail } from "./unplanned-freight-rail";

const trip: TripListItem = {
  id: "trip-1",
  tripNumber: "TRIP-000001",
  name: "Detroit run",
  status: "Planning",
  version: 1,
  driverId: "driver-1",
  truckId: "truck-1",
  trailerId: "trailer-1",
  plannedStartAt: "2026-08-21T12:00:00.000Z",
  plannedEndAt: "2026-08-21T22:00:00.000Z",
  plannedMiles: null,
  loadCount: 1,
  stopCount: 2,
  grossCents: null,
  driver: { id: "driver-1", label: "Alex Driver", status: "Active" },
  truck: { id: "truck-1", label: "T-12", status: "Active" },
  trailer: { id: "trailer-1", label: "TR-7", status: "Active", nominalVehicleCapacity: 7 },
  stops: [
    { id: "s1", sequence: 1, name: "Detroit auction", city: "Detroit", state: "MI", purpose: "Pickup", status: "Planned", appointmentStartAt: null, appointmentEndAt: null, plannedArrivalAt: null, actualArrivalAt: null, actualDepartureAt: null },
    { id: "s2", sequence: 2, name: "Cleveland dealer", city: "Cleveland", state: "OH", purpose: "Delivery", status: "Planned", appointmentStartAt: null, appointmentEndAt: null, plannedArrivalAt: null, actualArrivalAt: null, actualDepartureAt: null },
  ],
  loads: [{ id: "load-1", loadNumber: "L-100", customerName: "Broker", status: "Pending", vehicleCount: 1, billingHref: "/billing?load=load-1" }],
  vehicleCount: 1,
  exceptionCount: 0,
  estimatedDriverPayCents: null,
};

describe("TripCard", () => {
  it("renders the run sequence and honest unknown money states", () => {
    const html = renderToStaticMarkup(React.createElement(TripCard, { trip, onOpen: vi.fn() }));
    expect(html).toContain("TRIP-000001");
    expect(html).toContain("Detroit auction");
    expect(html).toContain("Cleveland dealer");
    expect(html).toContain("Not allocated");
    expect(html).toContain("Not confirmed");
    expect(html).not.toContain("$0.00");
  });

  it("formats known integer cents only at the display edge", () => {
    const html = renderToStaticMarkup(
      React.createElement(TripCard, {
        trip: { ...trip, grossCents: 250625, estimatedDriverPayCents: 70175 },
        onOpen: vi.fn(),
        actions: React.createElement("button", null, "Release to driver"),
      })
    );
    expect(html).toContain("$2,506.25");
    expect(html).toContain("$701.75");
    expect(html).toContain("Release to driver");
  });
});

describe("UnplannedFreightRail", () => {
  it("shows the server eligibility reason and exact load link", () => {
    const item: UnplannedFreightItem = {
      id: "load-1",
      loadNumber: "L-100",
      customerName: "Broker",
      origin: "Detroit, MI",
      destination: "Cleveland, OH",
      pickupDate: "2026-08-21T00:00:00.000Z",
      status: "Pending",
      vehicleCount: 1,
      grossCents: 60000,
      billingHref: "/billing?load=load-1",
      eligibility: {
        eligible: false,
        code: "directly_dispatched",
        message: "Move this direct driver assignment to the Trip before planning it.",
        moveRequired: true,
      },
    };
    const html = renderToStaticMarkup(React.createElement(UnplannedFreightRail, {
      items: [item],
      eligibleCount: 0,
      isLoading: false,
      error: null,
      onRetry: vi.fn(),
    }));
    expect(html).toContain("Move this direct driver assignment");
    expect(html).toContain("href=\"/billing?load=load-1\"");
    expect(html).not.toContain("Add to Trip");
  });
});
